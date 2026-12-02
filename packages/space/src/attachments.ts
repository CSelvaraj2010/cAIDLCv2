import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import type { Pool, PoolClient } from "pg";
import { MAX_ATTACHMENT_BYTES, type AttachmentFormat } from "@caidlc/core";

/**
 * Intent attachments (slice 45, as the sample): text files are kept as they are; PDF, Word (.docx) and Excel
 * (.xlsx) files are extracted to text, which is what the stages read. Their text is stored once per space under
 * its SHA-256, so drafts, runs and lane runs carry only that reference.
 */

export class AttachmentRefused extends Error {}

export type ExtractedAttachment = {
  /** The name the stages see: the file's own for text, `<file>.txt` for extracted text. */
  name: string;
  body: string;
  /** The file's size as uploaded. */
  size: number;
  from?: AttachmentFormat;
};

/** A safe attachment name for a file name. */
export function attachmentFileName(fileName: string): string {
  const cleaned = fileName
    .replace(/[^A-Za-z0-9._ -]+/g, "_")
    .replace(/^[^A-Za-z0-9]+/, "")
    .trim();
  return (cleaned || "attachment").slice(0, 110);
}

/** An unused name: `name`, else `2-name`, `3-name`, and so on. */
export function uniqueAttachmentName(name: string, taken: ReadonlySet<string>): string {
  let candidate = name;
  for (let n = 2; taken.has(candidate); n++) candidate = `${n}-${name}`.slice(0, 120);
  return candidate;
}

const ZIP_ENTRY_LIMIT = 64 * 1024 * 1024;

function startsWith(bytes: Uint8Array, text: string): boolean {
  if (bytes.length < text.length) return false;
  for (let index = 0; index < text.length; index++) if (bytes[index] !== text.charCodeAt(index)) return false;
  return true;
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

/** The entries of a zip file that match, refusing ones that inflate past a sane size. */
function unzip(bytes: Uint8Array, wanted: (name: string) => boolean): Record<string, string> {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        if (!wanted(file.name)) return false;
        if (file.originalSize > ZIP_ENTRY_LIMIT) throw new AttachmentRefused("expands to more than 64 MB");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof AttachmentRefused) throw error;
    throw new AttachmentRefused("could not be opened");
  }
  const decoder = new TextDecoder();
  return Object.fromEntries(Object.entries(entries).map(([name, data]) => [name, decoder.decode(data)]));
}

/** A Word document's paragraphs, tabs and line breaks as plain text. */
export function docxText(bytes: Uint8Array): string {
  const xml = unzip(bytes, (name) => name === "word/document.xml")["word/document.xml"];
  if (xml === undefined) throw new AttachmentRefused("is not a Word document");
  const text = xml
    // Field codes and deleted text are not what the document says.
    .replace(/<w:(instrText|delText)\b[^>]*>[\s\S]*?<\/w:\1>/g, "")
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:(br|cr)\b[^>]*\/>/g, "\n")
    .replace(/<\/w:tc>/g, "\t")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeXml(text)
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/.exec(reference)?.[0] ?? "";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return Math.max(0, index - 1);
}

function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function inlineText(xml: string): string {
  return decodeXml([...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((match) => match[1] ?? "").join(""));
}

/** An Excel workbook's sheets, each as CSV under its name. Formulas give their last computed value. */
export function xlsxText(bytes: Uint8Array): string {
  const files = unzip(
    bytes,
    (name) => name === "xl/workbook.xml" || name === "xl/_rels/workbook.xml.rels" || name === "xl/sharedStrings.xml" || /^xl\/worksheets\/[^/]+\.xml$/.test(name),
  );
  const workbook = files["xl/workbook.xml"];
  if (workbook === undefined) throw new AttachmentRefused("is not an Excel workbook");
  const shared = [...(files["xl/sharedStrings.xml"] ?? "").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((match) =>
    inlineText((match[1] ?? "").replace(/<rPh\b[\s\S]*?<\/rPh>/g, "")),
  );
  const targets = new Map(
    [...(files["xl/_rels/workbook.xml.rels"] ?? "").matchAll(/<Relationship\b[^>]*>/g)].map((match) => {
      const tag = match[0];
      const id = /\bId="([^"]+)"/.exec(tag)?.[1] ?? "";
      const target = (/\bTarget="([^"]+)"/.exec(tag)?.[1] ?? "").replace(/^\/?xl\//, "").replace(/^\//, "");
      return [id, `xl/${target}`] as const;
    }),
  );
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((match, index) => {
    const tag = match[0];
    const name = decodeXml(/\bname="([^"]*)"/.exec(tag)?.[1] ?? `Sheet${index + 1}`);
    const relation = /\br:id="([^"]+)"/.exec(tag)?.[1];
    return { name, path: (relation && targets.get(relation)) || `xl/worksheets/sheet${index + 1}.xml` };
  });
  const sections: string[] = [];
  for (const sheet of sheets) {
    const xml = files[sheet.path];
    if (xml === undefined) continue;
    const rows: string[] = [];
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const cell of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attributes = cell[1] ?? "";
        const inner = cell[2] ?? "";
        const reference = /\br="([A-Z]+)\d+"/.exec(attributes)?.[1];
        const type = /\bt="([^"]+)"/.exec(attributes)?.[1];
        const raw = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        let value = "";
        if (type === "s") value = shared[Number(raw)] ?? "";
        else if (type === "inlineStr") value = inlineText(inner);
        else if (type === "b") value = raw === "1" ? "TRUE" : raw === undefined ? "" : "FALSE";
        else value = raw === undefined ? "" : decodeXml(raw);
        const at = reference ? columnIndex(reference) : cells.length;
        while (cells.length < at) cells.push("");
        cells[at] = csvCell(value);
      }
      while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
      rows.push(cells.join(","));
    }
    while (rows.length > 0 && rows[rows.length - 1] === "") rows.pop();
    sections.push(`## Sheet: ${sheet.name}\n\n${rows.join("\n")}`);
  }
  return sections.join("\n\n").trim();
}

async function pdfText(bytes: Uint8Array): Promise<string> {
  let pages: string[];
  try {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const document = await getDocumentProxy(new Uint8Array(bytes));
    pages = (await extractText(document, { mergePages: false })).text;
  } catch {
    throw new AttachmentRefused("could not be read as a PDF");
  }
  // A scanned PDF has pages but no text layer: nothing to extract.
  if (pages.every((page) => page.trim().length === 0)) return "";
  return pages
    .map((page, index) => `--- Page ${index + 1} ---\n${page.trim()}`)
    .join("\n\n")
    .trim();
}

/** A text file's text, or undefined when the bytes are not UTF-8 text. */
function plainText(bytes: Uint8Array): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\u0000") ? undefined : text.replace(/^\uFEFF/, "");
  } catch {
    return undefined;
  }
}

function capped(text: string): string {
  const encoded = new TextEncoder().encode(text);
  if (encoded.length <= MAX_ATTACHMENT_BYTES) return text;
  const note = "\n\n[Text cut at 5 MB.]";
  return new TextDecoder().decode(encoded.slice(0, MAX_ATTACHMENT_BYTES - note.length)).replace(/\uFFFD$/, "") + note;
}

/**
 * One uploaded file as an attachment: its text, or the text extracted from a PDF, Word or Excel file. A file over
 * 5 MB, a binary file of another format, and a PDF with no text layer are refused with the reason.
 */
export async function extractAttachment(fileName: string, bytes: Uint8Array): Promise<ExtractedAttachment> {
  const name = attachmentFileName(fileName);
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new AttachmentRefused(`${fileName} is larger than 5 MB.`);
  const refuse = (why: string): never => {
    throw new AttachmentRefused(`${fileName} ${why}.`);
  };
  const extracted = async (from: AttachmentFormat, read: () => string | Promise<string>): Promise<ExtractedAttachment> => {
    let text: string;
    try {
      text = await read();
    } catch (error) {
      return refuse(error instanceof AttachmentRefused ? error.message : "could not be read");
    }
    if (text.trim().length === 0) refuse(from === "pdf" ? "has no text to extract (a scanned PDF?)" : "has no text to extract");
    return { name: `${name}.txt`.slice(0, 120), body: capped(text), size: bytes.length, from };
  };
  if (startsWith(bytes, "%PDF")) return extracted("pdf", () => pdfText(bytes));
  if (startsWith(bytes, "PK\u0003\u0004")) {
    const lower = fileName.toLowerCase();
    if (lower.endsWith(".docx")) return extracted("docx", () => docxText(bytes));
    if (lower.endsWith(".xlsx")) return extracted("xlsx", () => xlsxText(bytes));
    // A zip without a telling extension: look inside.
    let inside: Record<string, string> = {};
    try {
      inside = unzip(bytes, (entry) => entry === "[Content_Types].xml");
    } catch {
      // Not a readable zip; refused below.
    }
    const types = inside["[Content_Types].xml"] ?? "";
    if (types.includes("wordprocessingml.document.main")) return extracted("docx", () => docxText(bytes));
    if (types.includes("spreadsheetml.sheet.main")) return extracted("xlsx", () => xlsxText(bytes));
    return refuse("is not a text, PDF, Word (.docx) or Excel (.xlsx) file");
  }
  const text = plainText(bytes);
  if (text === undefined) return refuse("is not a text, PDF, Word (.docx) or Excel (.xlsx) file");
  return { name, body: text, size: bytes.length };
}

export function attachmentDigest(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

const attachmentSchemaSql = `
create table if not exists attachment_bodies (
  space_id uuid not null,
  digest text not null,
  body text not null,
  stored_at timestamptz not null default now(),
  primary key (space_id, digest)
);
`;

/** The space's attachment text, stored once under its SHA-256. */
export class PostgresAttachments {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(attachmentSchemaSql);
  }

  /** Stores the text and returns its digest. Storing it again marks it fresh, so a sweep leaves it. */
  async put(spaceId: string, body: string): Promise<string> {
    const digest = attachmentDigest(body);
    await this.pool.query(
      `insert into attachment_bodies (space_id, digest, body) values ($1, $2, $3)
       on conflict (space_id, digest) do update set stored_at = now()`,
      [spaceId, digest, body],
    );
    return digest;
  }

  async body(spaceId: string, digest: string): Promise<string | undefined> {
    const result = await this.pool.query<{ body: string }>("select body from attachment_bodies where space_id = $1 and digest = $2", [spaceId, digest]);
    return result.rows[0]?.body;
  }
}

/**
 * Removes attachment text no draft and no run refers to any more, older than a day so an upload not yet on its
 * draft is left alone. Called when intents are deleted.
 */
export async function sweepAttachments(client: PoolClient): Promise<number> {
  const present = await client.query<{ found: string | null }>("select to_regclass('attachment_bodies')::text as found");
  if (!present.rows[0]?.found) return 0;
  const drafts = (await client.query<{ found: string | null }>("select to_regclass('intent_drafts')::text as found")).rows[0]?.found;
  const runs = (await client.query<{ found: string | null }>("select to_regclass('workflow_runs')::text as found")).rows[0]?.found;
  const result = await client.query(
    `delete from attachment_bodies b
      where b.stored_at < now() - interval '1 day'
        ${drafts ? `and not exists (select 1 from intent_drafts d, jsonb_array_elements(d.attachments) a where d.space_id = b.space_id and a->>'digest' = b.digest)` : ""}
        ${runs ? `and not exists (select 1 from workflow_runs r, jsonb_array_elements(coalesce(r.input->'attachments', '[]'::jsonb)) a where r.input->>'spaceId' = b.space_id::text and a->>'digest' = b.digest)` : ""}`,
  );
  return result.rowCount ?? 0;
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { AttachmentRefused, attachmentDigest, extractAttachment, uniqueAttachmentName } from "@caidlc/space";

// Slice 45: attachments at the sample's limits and formats. Text is kept; PDF, Word and Excel become their text.

function docx(paragraphs: string[]): Uint8Array {
  const body = paragraphs
    .map((text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`)
    .join("");
  return zipSync({
    "[Content_Types].xml": strToU8(
      '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    "word/document.xml": strToU8(
      `<w:document><w:body>${body}<w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r><w:r><w:instrText>PAGE</w:instrText></w:r></w:p></w:body></w:document>`,
    ),
  });
}

function xlsx(): Uint8Array {
  return zipSync({
    "xl/workbook.xml": strToU8('<workbook><sheets><sheet name="Cases" sheetId="1" r:id="rId1"/><sheet name="Empty &amp; done" sheetId="2" r:id="rId2"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    ),
    "xl/sharedStrings.xml": strToU8("<sst><si><t>input</t></si><si><t>expected</t></si><si><r><t>a,</t></r><r><t> b</t></r></si></sst>"),
    "xl/worksheets/sheet1.xml": strToU8(
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>42</v></c></row>' +
        '<row r="3"><c r="B3" t="inlineStr"><is><t>said "hi"</t></is></c><c r="C3" t="b"><v>1</v></c></row></sheetData></worksheet>',
    ),
    "xl/worksheets/sheet2.xml": strToU8("<worksheet><sheetData/></worksheet>"),
  });
}

/** A one-page PDF whose page draws `text`, with a correct cross-reference table. */
function pdf(text: string): Uint8Array {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return strToU8(out);
}

test("a text file is kept as it is, under a safe name", async () => {
  const kept = await extractAttachment("../my notes?.md", strToU8("﻿# Notes\nline"));
  assert.deepEqual(kept, { name: "my notes_.md", body: "# Notes\nline", size: 15 });
});

test("a Word document becomes its paragraphs, without field codes", async () => {
  const extracted = await extractAttachment("Spec v2.docx", docx(["Checkout must &amp; shall", "", "Second paragraph"]));
  assert.equal(extracted.name, "Spec v2.docx.txt");
  assert.equal(extracted.from, "docx");
  assert.equal(extracted.body, "Checkout must & shall\n\nSecond paragraph\nA\tB");
});

test("an Excel workbook becomes CSV per sheet, shared strings and inline strings resolved", async () => {
  const extracted = await extractAttachment("cases.xlsx", xlsx());
  assert.equal(extracted.from, "xlsx");
  assert.equal(extracted.body, '## Sheet: Cases\n\ninput,expected\n"a, b",,42\n,"said ""hi""",TRUE\n\n## Sheet: Empty & done');
});

test("a PDF becomes its text, page by page", async () => {
  const extracted = await extractAttachment("brief.pdf", pdf("Refunds within 30 days"));
  assert.equal(extracted.name, "brief.pdf.txt");
  assert.equal(extracted.from, "pdf");
  assert.match(extracted.body, /^--- Page 1 ---\nRefunds within 30 days/);
});

test("other binaries, files past 5 MB and documents without text are refused with the reason", async () => {
  await assert.rejects(extractAttachment("logo.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 1])), (error: Error) => {
    assert.ok(error instanceof AttachmentRefused);
    assert.equal(error.message, "logo.png is not a text, PDF, Word (.docx) or Excel (.xlsx) file.");
    return true;
  });
  await assert.rejects(extractAttachment("big.log", new Uint8Array(5 * 1024 * 1024 + 1).fill(65)), /big\.log is larger than 5 MB\./);
  await assert.rejects(extractAttachment("archive.zip", zipSync({ "a.txt": strToU8("x") })), /archive\.zip is not a text, PDF/);
  await assert.rejects(extractAttachment("empty.docx", docx([]).subarray(0, 30)), /empty\.docx could not be opened\./);
  await assert.rejects(extractAttachment("blank.pdf", pdf("")), /blank\.pdf has no text to extract/);
  // At exactly 5 MB a text file is accepted.
  assert.equal((await extractAttachment("edge.log", new Uint8Array(5 * 1024 * 1024).fill(65))).size, 5 * 1024 * 1024);
});

test("names stay unique and the stored text is keyed by its SHA-256", () => {
  assert.equal(uniqueAttachmentName("a.md", new Set(["a.md", "2-a.md"])), "3-a.md");
  assert.equal(attachmentDigest("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

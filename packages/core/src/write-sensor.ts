import type { SensorSeverity, SensorVerdict } from "./sensor.js";

/**
 * Write-mode sensors (upstream: a sensor manifest without `fire_on: gate`, such as `linter` and
 * `type-check`). Upstream fires them on each Write or Edit of a file matching the manifest's `matches`
 * glob. The engine runs them once after the stage's last CLI turn, inside the stage sandbox, on the files
 * the stage changed. A check that could not really run (no config, the tool missing, the project's
 * dependencies not installed) is INCONCLUSIVE (`could_not_run`): never a pass and never a failure.
 */

export type WriteSensor = { sensorId: string; severity: SensorSeverity; files: string[] };

/** A sensor manifest's firing mode: `fire_on: gate` runs on the stage document, anything else on writes. */
export function sensorFiresOn(manifestBody: string): "gate" | "write" {
  const text = /^---\r?\n([\s\S]*?)\r?\n---/.exec(manifestBody)?.[1] ?? "";
  return /^fire_on:\s*gate\s*$/m.test(text) ? "gate" : "write";
}

/** The manifest's `matches` glob, or null. */
export function sensorMatches(manifestBody: string): string | null {
  const text = /^---\r?\n([\s\S]*?)\r?\n---/.exec(manifestBody)?.[1] ?? "";
  const raw = /^matches:\s*(.+?)\s*$/m.exec(text)?.[1];
  if (!raw) return null;
  return raw.replace(/^["']|["']$/g, "");
}

/** A glob with `**`, `*`, `?` and `{a,b}` as a regular expression over forward-slash paths. */
export function globRegExp(glob: string): RegExp {
  let out = "";
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index] as string;
    if (char === "*" && glob[index + 1] === "*") {
      const slash = glob[index + 2] === "/";
      out += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (char === "*") {
      out += "[^/]*";
    } else if (char === "?") {
      out += "[^/]";
    } else if (char === "{") {
      const end = glob.indexOf("}", index);
      if (end < 0) throw new Error(`Glob ${glob} has an unclosed brace`);
      out += `(?:${glob
        .slice(index + 1, end)
        .split(",")
        .map((part) => part.replace(/[.+^$()|[\]\\]/g, "\\$&"))
        .join("|")})`;
      index = end;
    } else {
      out += char.replace(/[.+^$()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`);
}

/** Paths a shell command may name without quoting tricks; anything else is left out of the check. */
const safePath = /^[A-Za-z0-9._/@+-]+$/;

/**
 * The write-mode sensors a stage names, each with the changed files its glob matches.
 * A sensor with no matching file does not fire, as upstream's write hook would not.
 */
export function writeSensorsFor(input: {
  sensorIds: readonly string[];
  sensorBodies: Readonly<Record<string, string>>;
  severities: Readonly<Record<string, SensorSeverity>>;
  touched: readonly string[];
}): WriteSensor[] {
  const sensors: WriteSensor[] = [];
  for (const sensorId of input.sensorIds) {
    const body = input.sensorBodies[sensorId];
    if (body === undefined || sensorFiresOn(body) !== "write") continue;
    const glob = sensorMatches(body);
    if (!glob) continue;
    const pattern = globRegExp(glob);
    const files = [...new Set(input.touched)].filter((file) => safePath.test(file) && pattern.test(file)).sort();
    if (files.length === 0) continue;
    sensors.push({ sensorId, severity: input.severities[sensorId] ?? "advisory", files });
  }
  return sensors;
}

const marker = "CAIDLC_SENSOR";

/** The shell command for one write-mode sensor, run in the sandbox. It never needs the network. */
export function writeSensorCommand(sensor: Pick<WriteSensor, "sensorId" | "files">): string {
  const enter = `cd /workspace/repo 2>/dev/null || { echo "${marker} no-checkout"; exit 0; }`;
  const deps = `[ -d node_modules ] && echo "${marker} deps" || echo "${marker} no-deps"`;
  if (sensor.sensorId === "type-check") {
    return [
      enter,
      `[ -f tsconfig.json ] || { echo "${marker} no-config"; exit 0; }`,
      deps,
      `TSC=./node_modules/.bin/tsc; [ -x "$TSC" ] || TSC=tsc`,
      `command -v "$TSC" >/dev/null 2>&1 || [ -x "$TSC" ] || { echo "${marker} no-tool"; exit 0; }`,
      `"$TSC" --noEmit --pretty false -p tsconfig.json 2>&1; echo "${marker} exit $?"`,
    ].join("\n");
  }
  if (sensor.sensorId === "linter") {
    return [
      enter,
      `found=; for f in eslint.config.js eslint.config.mjs eslint.config.cjs eslint.config.ts .eslintrc .eslintrc.js .eslintrc.cjs .eslintrc.json .eslintrc.yml .eslintrc.yaml; do [ -f "$f" ] && found=1; done`,
      `[ -n "$found" ] || { echo "${marker} no-config"; exit 0; }`,
      deps,
      `ESL=./node_modules/.bin/eslint; [ -x "$ESL" ] || ESL=eslint`,
      `command -v "$ESL" >/dev/null 2>&1 || [ -x "$ESL" ] || { echo "${marker} no-tool"; exit 0; }`,
      `"$ESL" --format json -- ${sensor.files.join(" ")} > /tmp/caidlc-eslint.json 2>/tmp/caidlc-eslint.err; code=$?`,
      `echo "${marker} exit $code"; echo "${marker} json $(tr -d '\\n' < /tmp/caidlc-eslint.json)"; head -c 400 /tmp/caidlc-eslint.err`,
    ].join("\n");
  }
  return `echo "${marker} unsupported"`;
}

/** TypeScript errors that mean a dependency is not installed, not that the code is wrong. */
const resolutionCodes = new Set(["TS2307", "TS2792", "TS7016", "TS2688", "TS2875"]);

/** Reads a write-mode sensor's output into a verdict. */
export function readWriteSensor(sensor: Pick<WriteSensor, "sensorId" | "files">, output: string): { verdict: SensorVerdict; detail: string } {
  const lines = output.split(/\r?\n/);
  const flags = new Set(lines.filter((line) => line.startsWith(`${marker} `)).map((line) => line.slice(marker.length + 1).split(" ")[0]));
  const named = sensor.files.length === 1 ? sensor.files[0] : `${sensor.files.length} files`;
  if (flags.has("no-checkout")) return inconclusive("There is no repository checkout to check.");
  if (flags.has("unsupported")) return inconclusive(`The engine does not run ${sensor.sensorId} on writes.`);
  if (flags.has("no-config")) {
    return inconclusive(
      sensor.sensorId === "type-check"
        ? `The repository has no tsconfig.json at its root, so ${named} could not be type-checked.`
        : `The repository has no eslint configuration, so ${named} could not be linted.`,
    );
  }
  if (flags.has("no-tool")) return inconclusive(`${sensor.sensorId === "type-check" ? "tsc" : "eslint"} is not in the sandbox.`);
  const exit = Number(/^CAIDLC_SENSOR exit (\d+)$/m.exec(output)?.[1] ?? Number.NaN);
  if (Number.isNaN(exit)) return inconclusive(`${sensor.sensorId} printed no result.`);
  const noDeps = flags.has("no-deps");

  if (sensor.sensorId === "type-check") {
    const errors = lines
      .map((line) => /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line.trim()))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => ({ file: (match[1] as string).replace(/^\.\//, ""), line: match[2], code: match[4] as string, message: match[5] as string }));
    if (exit === 0) return { verdict: "passed", detail: cap(`tsc found no errors; checked after changes to ${named}.`) };
    const resolution = errors.filter((error) => resolutionCodes.has(error.code));
    if (resolution.length > 0 && noDeps) {
      return inconclusive(
        `The project's dependencies are not installed in the sandbox, so tsc could not resolve ${resolution.length} import(s) (first: ${resolution[0]?.message}). ${errors.length} error(s) in all.`,
      );
    }
    const mine = errors.filter((error) => sensor.files.includes(error.file) && !resolutionCodes.has(error.code));
    if (mine.length > 0) {
      return {
        verdict: "failed",
        detail: cap(`${mine.length} type error(s) in changed files: ${mine.slice(0, 5).map((error) => `${error.file}:${error.line} ${error.code} ${error.message}`).join("; ")}`),
      };
    }
    if (errors.length === 0) return inconclusive(`tsc exited ${exit} without reporting an error.`);
    return { verdict: "passed", detail: cap(`No type error in the changed files; ${errors.length} error(s) elsewhere in the project.`) };
  }

  if (sensor.sensorId === "linter") {
    if (exit === 2) {
      const said = lines.map((line) => line.trim()).filter((line) => line && !line.startsWith(marker) && !line.startsWith("Oops!"));
      const reason = said.find((line) => /Cannot find|not found|Error/i.test(line)) ?? said[0] ?? "eslint could not load its configuration";
      return inconclusive(`eslint could not run${noDeps ? " (the project's dependencies are not installed)" : ""}: ${reason}`);
    }
    const json = /^CAIDLC_SENSOR json (.*)$/m.exec(output)?.[1] ?? "";
    let results: { filePath?: string; errorCount?: number; warningCount?: number; messages?: { line?: number; ruleId?: string | null; message?: string; severity?: number }[] }[];
    try {
      results = JSON.parse(json) as typeof results;
    } catch {
      return inconclusive("eslint printed no readable report.");
    }
    const errors = results.flatMap((result) =>
      (result.messages ?? [])
        .filter((message) => message.severity === 2)
        .map((message) => `${relative(result.filePath ?? "")}:${message.line ?? "?"} ${message.ruleId ?? "error"} ${message.message ?? ""}`),
    );
    const warnings = results.reduce((sum, result) => sum + (result.warningCount ?? 0), 0);
    if (errors.length > 0) return { verdict: "failed", detail: cap(`${errors.length} lint error(s): ${errors.slice(0, 5).join("; ")}`) };
    return { verdict: "passed", detail: cap(`eslint found no errors in ${named}${warnings > 0 ? ` (${warnings} warning(s))` : ""}.`) };
  }
  return inconclusive(`The engine does not run ${sensor.sensorId} on writes.`);
}

function relative(file: string): string {
  return file.replace(/^\/workspace\/repo\//, "");
}

function inconclusive(detail: string): { verdict: SensorVerdict; detail: string } {
  return { verdict: "could_not_run", detail: cap(detail) };
}

function cap(text: string): string {
  return text.length <= 2000 ? text : `${text.slice(0, 1997)}...`;
}

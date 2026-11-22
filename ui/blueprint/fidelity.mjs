/**
 * The fidelity harness (spec §10, Task 17).
 *
 * It answers one question: does a user-supplied rebuild satisfy the package's
 * acceptance checks? It never builds the rebuild and never executes the original
 * target, so the answer stays a comparison of evidence, not a new observation.
 *
 * A failed criterion is reported as a blueprint defect by default — ambiguity or
 * missing evidence in the package — unless the corpus marks it `rebuild-defect`.
 * That default keeps the harness honest: the rebuild is only excused when someone
 * wrote down why.
 */

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { verifyManifest } from "./manifest.mjs";
import { runAcceptance } from "./run-acceptance.mjs";
import { transcriptClientFromPackage } from "./transcript-client.mjs";

export const REPORT_SCHEMA = "rea.blueprint.rebuild-report";
export const REPORT_SCHEMA_VERSION = 2;

/** What a report states without a declaration: the basis is unknown, and only
 * equality with the original is excluded. */
const UNDECLARED_SCOPE = Object.freeze({
  basis: "nicht deklariert",
  original_accessible: null,
  proves:
    "Der Bericht belegt nur, dass der geprüfte Rebuild die aufgeführten Prüfungen besteht; woraus er abgeleitet wurde und ob das Original zugänglich war, ist nicht erklärt.",
  does_not_prove: ["Gleichheit mit dem Originalartefakt"],
});

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Validates the caller's declaration of what the run proves.
 *
 * The fields are display-ready German on purpose: the packaged report is read by
 * a builder, and the scope is the one part of it that must not be inferred.
 */
export function normaliseScope(scope) {
  if (scope === undefined) {
    return {
      ...UNDECLARED_SCOPE,
      does_not_prove: [...UNDECLARED_SCOPE.does_not_prove],
    };
  }
  const {
    basis,
    original_accessible: accessible,
    proves,
    does_not_prove: doesNotProve,
  } = scope ?? {};
  const valid =
    typeof scope === "object" &&
    !Array.isArray(scope) &&
    nonEmptyString(basis) &&
    typeof accessible === "boolean" &&
    nonEmptyString(proves) &&
    Array.isArray(doesNotProve) &&
    doesNotProve.length > 0 &&
    doesNotProve.every(nonEmptyString);
  if (!valid) {
    throw new FidelityError(
      "scope needs basis, original_accessible, proves and a non-empty does_not_prove",
      { code: "blueprint.fidelity.scope" },
    );
  }
  return {
    basis,
    original_accessible: accessible,
    proves,
    does_not_prove: [...doesNotProve],
  };
}
export const CLASSIFICATIONS = ["blueprint-defect", "rebuild-defect"];

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

export class FidelityError extends Error {
  constructor(message, { code = "blueprint.fidelity" } = {}) {
    super(message);
    this.name = "FidelityError";
    this.code = code;
  }
}

/** Reads a ZIP into `{ name, bytes }` entries; no dependencies, no zip64. */
export function readZipEntries(buffer) {
  let eocd = -1;
  const stop = Math.max(0, buffer.length - 66_000);
  for (let index = buffer.length - 22; index >= stop; index -= 1) {
    if (buffer.readUInt32LE(index) === EOCD_SIGNATURE) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) {
    throw new FidelityError("package is not a readable zip archive");
  }
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new FidelityError("package has a damaged central directory");
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new FidelityError(`package entry ${name} has a damaged header`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(start, start + compressedSize);
    entries.push({
      name,
      bytes: method === 8 ? inflateRawSync(raw) : Buffer.from(raw),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function unpackToTemp(zipPath) {
  const dir = await mkdtemp(join(tmpdir(), "rea-fidelity-unpacked-"));
  for (const entry of readZipEntries(await readFile(zipPath))) {
    const full = join(dir, entry.name);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, entry.bytes);
  }
  return dir;
}

async function packageRoot(path) {
  const info = await stat(path).catch(() => null);
  if (!info) throw new FidelityError(`package ${path} does not exist`);
  return info.isDirectory() ? path : unpackToTemp(path);
}

function readJson(root, name) {
  const full = join(root, name);
  if (!existsSync(full)) return null;
  return readFile(full, "utf8").then((text) => JSON.parse(text));
}

/**
 * Verifies the package and returns its IR and acceptance file.
 *
 * `verifyManifest` reads synchronously, so the declared files are read first; a
 * missing or edited file then shows up as a hash mismatch instead of an exception
 * somewhere in the middle of the comparison.
 */
async function loadVerifiedPackage(packagePath) {
  const root = await packageRoot(packagePath);
  const manifest = await readJson(root, "MANIFEST.json");
  if (!manifest) {
    throw new FidelityError(`package ${root} has no manifest (MANIFEST.json)`);
  }
  const contents = new Map();
  for (const entry of Array.isArray(manifest.files) ? manifest.files : []) {
    const full = join(root, String(entry?.path ?? ""));
    contents.set(
      entry?.path,
      existsSync(full) ? await readFile(full) : Buffer.alloc(0),
    );
  }
  const verified = verifyManifest(
    manifest,
    (path) => contents.get(path) ?? Buffer.alloc(0),
  );
  if (!verified.ok) {
    const [first] = verified.violations;
    throw new FidelityError(
      `package manifest does not match its files: ${first.subject} — ${first.detail}`,
      { code: "manifest.hash_mismatch" },
    );
  }
  const blueprint = await readJson(root, "blueprint.json");
  if (!blueprint) {
    throw new FidelityError(`package ${root} has no blueprint.json`);
  }
  const acceptance = await readJson(root, "acceptance.json");
  if (!acceptance) {
    throw new FidelityError(`package ${root} has no acceptance.json`);
  }
  return { blueprint, acceptance, root };
}

/** Only a failed criterion carries a classification; a pass needs no excuse. */
function classify(verdicts, expectations) {
  const declared = expectations?.classification ?? {};
  return verdicts.map((item) => {
    if (item.status !== "failed") return item;
    const marked = CLASSIFICATIONS.find((value) => value === declared[item.id]);
    return { ...item, classification: marked ?? "blueprint-defect" };
  });
}

function buildReport(blueprint, result, expectations, scope) {
  return {
    schema: REPORT_SCHEMA,
    schema_version: REPORT_SCHEMA_VERSION,
    package: { id: blueprint.id, ceiling: blueprint.ceiling?.ceiling ?? null },
    scope,
    criteria: classify(result.verdicts, expectations),
    summary: {
      passed: result.passed,
      failed: result.failed,
      skipped: result.skipped,
      unexecutable: result.unexecutable,
    },
    // A skipped check confirmed nothing, so it cannot count as a pass: an
    // unexecutable criterion blocks completion (spec §9) just like a failure.
    verdict:
      result.failed === 0 && result.unexecutable === 0 && result.skipped === 0
        ? "pass"
        : "fail",
  };
}

/**
 * Verifies the package, runs its acceptance checks against `rebuild`, and
 * returns the rebuild report. Nothing here writes the report; the CLI does.
 */
export async function runFidelity({
  package: packagePath,
  rebuild,
  expectations = {},
  request,
  harness,
  scope,
} = {}) {
  if (typeof rebuild !== "string" || rebuild === "") {
    throw new FidelityError("runFidelity needs a rebuild directory");
  }
  const { blueprint, acceptance, root } =
    await loadVerifiedPackage(packagePath);
  // HTTP checks describe requests the capture really made; answering them from
  // the package's transcript is what makes those checks executable instead of
  // skipped. `root` is the unpacked package, so a zip archive behaves exactly
  // like a directory instead of silently losing its transcript.
  const client = request ?? (await transcriptClientFromPackage(root));
  const result = await runAcceptance({
    file: acceptance,
    root: rebuild,
    request: client,
    harness,
  });
  // A browser sweep of the rebuild is the render proof for the route set: the
  // package's HTTP criterion can show that every URL answers, but only the
  // sweep shows that every route produced a DOM in a browser. Missing sweep
  // evidence is not silently treated as a pass.
  const sweep = await readJson(rebuild, "evidence/rebuild-route-sweep.json");
  if (sweep) {
    const total = Number(sweep.summary?.total ?? 0);
    const ok = Number(sweep.summary?.ok ?? 0);
    const failed = Number(sweep.summary?.failed ?? total - ok);
    const passed = total > 0 && ok === total && failed === 0;
    const sweepVerdict = {
      id: "rebuild.route-sweep",
      criterion:
        "Jede Route des Routeninventars rendert im Rebuild im Browser.",
      kind: "render",
      status: passed ? "passed" : "failed",
      detail: `${ok}/${total} Routen gerendert, ${failed} fehlgeschlagen`,
    };
    const merged = {
      ...result,
      verdicts: [...result.verdicts, sweepVerdict],
      passed: result.passed + (passed ? 1 : 0),
      failed: result.failed + (passed ? 0 : 1),
    };
    return buildReport(blueprint, merged, expectations, normaliseScope(scope));
  }
  return buildReport(blueprint, result, expectations, normaliseScope(scope));
}

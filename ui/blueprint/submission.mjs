/**
 * Proof-carrying submission for a rebuilt blueprint package.
 *
 * A rebuild alone proves that some files exist. The submission adds the missing
 * part: the external agent states what it claims, what it had to assume, and
 * which bytes support each claim. This module checks that contract without
 * trusting the report:
 *
 * - package identity is bound to the actual manifest digest;
 * - every evidence entry is resolved in the package, the rebuild or the
 *   submission directory, and its declared SHA-256 is recomputed;
 * - every claim names existing evidence, and every referenced acceptance
 *   criterion must have passed in the same run;
 * - the route sweep must cover the package's complete route inventory with
 *   status 200 and a recorded DOM digest;
 * - the acceptance harness runs against the rebuild, including the route-sweep
 *   criterion.
 *
 * The JSON Schema under `schemas/agent-report.schema.json` is the public shape.
 * This module performs the semantic checks that a schema cannot express (file
 * resolution, digests and criterion status).
 */

import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { runFidelity } from "./fidelity.mjs";
import { sha256Hex } from "./manifest.mjs";
import { verifyPackageDir } from "./package-verify.mjs";

export const AGENT_REPORT_SCHEMA = "rea.blueprint.agent-report";
export const AGENT_REPORT_SCHEMA_VERSION = 1;
export const SUBMISSION_RECEIPT_SCHEMA = "rea.blueprint.submission-receipt";
export const SUBMISSION_RECEIPT_SCHEMA_VERSION = 1;

const SHA256 = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export class SubmissionError extends Error {
  constructor(message, { code = "blueprint.submission" } = {}) {
    super(message);
    this.name = "SubmissionError";
    this.code = code;
  }
}

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function addFailure(failures, code, subject, detail) {
  failures.push({
    code,
    subject: subject ?? null,
    detail: String(detail ?? ""),
  });
}

/**
 * A report path is always relative and may never leave its declared root. The
 * same rule is applied to package, rebuild and submission evidence; otherwise a
 * report could "prove" a file outside the artifact it claims to describe.
 */
function safeRelativePath(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  if (
    value.includes("\\") ||
    value.startsWith("/") ||
    /^[A-Za-z]:/.test(value)
  ) {
    return null;
  }
  const path = value.replace(/^\.\//, "");
  if (path === "") return null;
  if (
    path.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    return null;
  }
  return path;
}

function resolveInside(base, path) {
  const root = resolve(base);
  const full = resolve(root, path);
  return full === root || full.startsWith(`${root}${sep}`) ? full : null;
}

async function hashFile(path) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return null;
  return sha256Hex(await readFile(path));
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

function manifestPaths(manifest) {
  return new Set(
    list(manifest?.files)
      .map((entry) => entry?.path)
      .filter((path) => typeof path === "string"),
  );
}

function criteriaMap(criteria) {
  if (criteria instanceof Map) return criteria;
  return new Map(
    list(criteria)
      .filter((item) => typeof item?.id === "string")
      .map((item) => [item.id, item]),
  );
}

/** Duplicate ids turn a proof into an ambiguous reference; reject them. */
function indexById(items, label, failures) {
  const index = new Map();
  for (const item of items) {
    const id = text(item?.id);
    if (!id) {
      addFailure(
        failures,
        `submission.${label}.id_missing`,
        label,
        "Der Eintrag hat keine id.",
      );
      continue;
    }
    if (!ID.test(id)) {
      addFailure(
        failures,
        `submission.${label}.id_invalid`,
        id,
        "Die id enthält Zeichen außerhalb von A-Z, a-z, 0-9, . _ / -.",
      );
    }
    if (index.has(id)) {
      addFailure(
        failures,
        `submission.${label}.id_duplicate`,
        id,
        "Die id ist doppelt.",
      );
      continue;
    }
    index.set(id, item);
  }
  return index;
}

function routePaths(inventory) {
  return [...new Set(list(inventory?.routes).map((route) => route?.path))]
    .filter((path) => typeof path === "string" && path !== "")
    .sort();
}

/**
 * Validates the route sweep against the package's route inventory. It is a
 * separate proof from the acceptance checks: a status-200 list without rendered
 * DOM digests does not establish that a browser rendered each route.
 */
export function validateRouteSweep(sweep, expectedPaths = []) {
  const expected = [...new Set(expectedPaths)].filter(Boolean).sort();
  const failures = [];
  const applicable = expected.length > 0;
  if (!applicable) {
    return {
      ok: true,
      applicable: false,
      total: 0,
      ok_count: 0,
      failed: 0,
      missing: [],
      unexpected: [],
      invalid: [],
      failures,
    };
  }
  const rows = list(sweep?.routes);
  const byPath = new Map();
  const invalid = [];
  let okCount = 0;
  for (const row of rows) {
    if (!object(row)) {
      invalid.push({ path: null, reason: "Eintrag ist kein Objekt" });
      continue;
    }
    const path = text(row.path);
    if (!path) {
      invalid.push({ path: null, reason: "path fehlt" });
      continue;
    }
    if (byPath.has(path)) {
      addFailure(
        failures,
        "submission.route_sweep.duplicate",
        path,
        "Die Route ist im Sweep doppelt.",
      );
      continue;
    }
    byPath.set(path, row);
    const valid =
      row.status === 200 &&
      !row.error &&
      typeof row.dom_sha256 === "string" &&
      SHA256.test(row.dom_sha256);
    if (!valid) {
      invalid.push({
        path,
        reason: row.error
          ? `error: ${row.error}`
          : row.status !== 200
            ? `status: ${row.status}`
            : "dom_sha256 fehlt oder ist kein SHA-256",
      });
    } else {
      okCount += 1;
    }
  }
  const missing = expected.filter((path) => !byPath.has(path));
  const unexpected = [...byPath.keys()]
    .filter((path) => !expected.includes(path))
    .sort();
  if (rows.length !== expected.length) {
    addFailure(
      failures,
      "submission.route_sweep.count",
      "routes",
      `Der Sweep führt ${rows.length} Route(n), das Inventar ${expected.length}.`,
    );
  }
  if (missing.length > 0) {
    addFailure(
      failures,
      "submission.route_sweep.missing",
      "routes",
      `Im Sweep fehlen: ${missing.join(", ")}.`,
    );
  }
  if (unexpected.length > 0) {
    addFailure(
      failures,
      "submission.route_sweep.unexpected",
      "routes",
      `Im Sweep stehen nicht inventarisierte Routen: ${unexpected.join(", ")}.`,
    );
  }
  if (invalid.length > 0) {
    addFailure(
      failures,
      "submission.route_sweep.invalid",
      "routes",
      `${invalid.length} Route(n) sind nicht als gerendert belegt: ${invalid
        .slice(0, 10)
        .map((item) => `${item.path ?? "?"} (${item.reason})`)
        .join(", ")}.`,
    );
  }
  const summary = object(sweep?.summary);
  if (!summary) {
    addFailure(
      failures,
      "submission.route_sweep.summary_missing",
      "summary",
      "Der Sweep hat keine summary.",
    );
  } else {
    if (Number(summary.total) !== expected.length) {
      addFailure(
        failures,
        "submission.route_sweep.summary_total",
        "summary.total",
        `summary.total ist ${summary.total}, erwartet ${expected.length}.`,
      );
    }
    if (Number(summary.ok) !== expected.length) {
      addFailure(
        failures,
        "submission.route_sweep.summary_ok",
        "summary.ok",
        `summary.ok ist ${summary.ok}, erwartet ${expected.length}.`,
      );
    }
    if (Number(summary.failed) !== 0) {
      addFailure(
        failures,
        "submission.route_sweep.summary_failed",
        "summary.failed",
        `summary.failed ist ${summary.failed}, erwartet 0.`,
      );
    }
  }
  return {
    ok: failures.length === 0,
    applicable: true,
    total: rows.length,
    ok_count: okCount,
    failed: rows.length - okCount,
    missing,
    unexpected,
    invalid,
    failures,
  };
}

/**
 * Validates report shape and semantics. `criteria` is the fidelity report's
 * verdict list; a claim that names a criterion is only accepted when that exact
 * criterion passed in this run.
 */
export async function validateAgentReport({
  report,
  packageRoot,
  rebuildRoot,
  reportDir,
  manifest = null,
  blueprint = null,
  manifestSha256 = null,
  criteria = [],
  routeSweepSha256 = null,
  expectedRoutes = [],
} = {}) {
  const failures = [];
  const value = object(report);
  if (!value) {
    addFailure(
      failures,
      "submission.report.shape",
      "report",
      "Der Report ist kein Objekt.",
    );
    return { ok: false, failures, summary: emptyReportSummary() };
  }
  if (value.schema !== AGENT_REPORT_SCHEMA) {
    addFailure(
      failures,
      "submission.report.schema",
      "schema",
      `Erwartet ${AGENT_REPORT_SCHEMA}.`,
    );
  }
  if (value.schema_version !== AGENT_REPORT_SCHEMA_VERSION) {
    addFailure(
      failures,
      "submission.report.version",
      "schema_version",
      `Erwartet ${AGENT_REPORT_SCHEMA_VERSION}.`,
    );
  }

  const packageInfo = object(value.package);
  if (!packageInfo) {
    addFailure(
      failures,
      "submission.package.missing",
      "package",
      "package fehlt.",
    );
  } else {
    if (text(packageInfo.id) !== text(blueprint?.id)) {
      addFailure(
        failures,
        "submission.package.id",
        "package.id",
        `Report ${packageInfo.id ?? "—"} passt nicht zu ${blueprint?.id ?? "—"}.`,
      );
    }
    if (
      typeof packageInfo.manifest_sha256 !== "string" ||
      !SHA256.test(packageInfo.manifest_sha256)
    ) {
      addFailure(
        failures,
        "submission.package.manifest_hash",
        "package.manifest_sha256",
        "manifest_sha256 fehlt oder ist kein SHA-256.",
      );
    } else if (
      manifestSha256 &&
      packageInfo.manifest_sha256 !== manifestSha256
    ) {
      addFailure(
        failures,
        "submission.package.manifest_hash_mismatch",
        "package.manifest_sha256",
        `Das Manifest hat ${manifestSha256}, der Report nennt ${packageInfo.manifest_sha256}.`,
      );
    }
  }

  const agent = object(value.agent);
  if (!agent || !text(agent.name)) {
    addFailure(
      failures,
      "submission.agent.name",
      "agent.name",
      "agent.name fehlt.",
    );
  }

  const claims = list(value.claims);
  const assumptions = list(value.assumptions);
  const evidence = list(value.evidence);
  if (!Array.isArray(value.claims)) {
    addFailure(
      failures,
      "submission.claims.shape",
      "claims",
      "claims ist kein Array.",
    );
  }
  if (claims.length === 0) {
    addFailure(
      failures,
      "submission.claims.empty",
      "claims",
      "claims ist leer.",
    );
  }
  if (!Array.isArray(value.assumptions)) {
    addFailure(
      failures,
      "submission.assumptions.shape",
      "assumptions",
      "assumptions ist kein Array.",
    );
  }
  if (!Array.isArray(value.evidence)) {
    addFailure(
      failures,
      "submission.evidence.shape",
      "evidence",
      "evidence ist kein Array.",
    );
  }
  if (evidence.length === 0) {
    addFailure(
      failures,
      "submission.evidence.empty",
      "evidence",
      "evidence ist leer.",
    );
  }

  const routeSweep = object(value.route_sweep);
  if (expectedRoutes.length > 0 && !routeSweep) {
    addFailure(
      failures,
      "submission.route_sweep.missing",
      "route_sweep",
      "Für ein Paket mit Routen muss der Report einen Routen-Sweep nennen.",
    );
  }
  if (routeSweep) {
    const path = safeRelativePath(routeSweep.path);
    if (!path) {
      addFailure(
        failures,
        "submission.route_sweep.path",
        "route_sweep.path",
        "route_sweep.path muss ein relativer Pfad ohne .. sein.",
      );
    }
    if (
      typeof routeSweep.sha256 !== "string" ||
      !SHA256.test(routeSweep.sha256)
    ) {
      addFailure(
        failures,
        "submission.route_sweep.hash",
        "route_sweep.sha256",
        "route_sweep.sha256 fehlt oder ist kein SHA-256.",
      );
    } else if (routeSweepSha256 && routeSweep.sha256 !== routeSweepSha256) {
      addFailure(
        failures,
        "submission.route_sweep.hash_mismatch",
        "route_sweep.sha256",
        `Der Sweep hat ${routeSweepSha256}, der Report nennt ${routeSweep.sha256}.`,
      );
    }
  }

  const evidenceIndex = indexById(evidence, "evidence", failures);
  const evidenceFiles = manifestPaths(manifest);
  let evidenceChecked = 0;
  for (const item of evidence) {
    const id = text(item?.id) ?? "?";
    const origin = item?.origin;
    const path = safeRelativePath(item?.path);
    if (!["package", "rebuild", "submission"].includes(origin)) {
      addFailure(
        failures,
        "submission.evidence.origin",
        id,
        "origin muss package, rebuild oder submission sein.",
      );
      continue;
    }
    if (!path) {
      addFailure(
        failures,
        "submission.evidence.path",
        id,
        "path muss ein relativer Pfad ohne .. sein.",
      );
      continue;
    }
    if (typeof item.sha256 !== "string" || !SHA256.test(item.sha256)) {
      addFailure(
        failures,
        "submission.evidence.hash",
        id,
        "sha256 fehlt oder ist kein SHA-256.",
      );
      continue;
    }
    let base = null;
    if (origin === "package") {
      base = packageRoot;
      if (!evidenceFiles.has(path)) {
        addFailure(
          failures,
          "submission.evidence.unlisted",
          id,
          `${path} steht nicht im Manifest des Pakets.`,
        );
        continue;
      }
    } else if (origin === "rebuild") {
      base = rebuildRoot;
    } else {
      base = reportDir;
    }
    const resolved = resolveInside(base, path);
    if (!resolved) {
      addFailure(
        failures,
        "submission.evidence.outside",
        id,
        `${path} liegt außerhalb von ${origin}.`,
      );
      continue;
    }
    const actual = await hashFile(resolved);
    if (!actual) {
      addFailure(
        failures,
        "submission.evidence.missing",
        id,
        `${path} ist in ${origin} nicht als Datei vorhanden.`,
      );
      continue;
    }
    evidenceChecked += 1;
    if (actual !== item.sha256) {
      addFailure(
        failures,
        "submission.evidence.hash_mismatch",
        id,
        `${path} hat ${actual}, der Report nennt ${item.sha256}.`,
      );
    }
  }

  const criterionIndex = criteriaMap(criteria);
  let claimsWithCriteria = 0;
  const claimIndex = indexById(claims, "claim", failures);
  for (const claim of claims) {
    const id = text(claim?.id) ?? "?";
    if (!text(claim?.statement)) {
      addFailure(
        failures,
        "submission.claim.statement",
        id,
        "statement fehlt.",
      );
    }
    const refs = list(claim?.evidence);
    if (refs.length === 0) {
      addFailure(
        failures,
        "submission.claim.evidence",
        id,
        "evidence ist leer.",
      );
    }
    for (const ref of refs) {
      if (typeof ref !== "string" || !evidenceIndex.has(ref)) {
        addFailure(
          failures,
          "submission.claim.evidence_unknown",
          id,
          `evidence ${String(ref)} ist nicht deklariert.`,
        );
      }
    }
    if (claim && claim.criteria !== undefined) {
      const refsCriteria = list(claim.criteria);
      if (!Array.isArray(claim.criteria)) {
        addFailure(
          failures,
          "submission.claim.criteria_shape",
          id,
          "criteria ist kein Array.",
        );
      }
      claimsWithCriteria += refsCriteria.length;
      for (const criterionId of refsCriteria) {
        const criterion = criterionIndex.get(criterionId);
        if (!criterion) {
          addFailure(
            failures,
            "submission.claim.criterion_unknown",
            id,
            `Kriterium ${String(criterionId)} ist nicht im Abnahmelauf.`,
          );
        } else if (criterion.status !== "passed") {
          addFailure(
            failures,
            "submission.claim.criterion_failed",
            id,
            `Kriterium ${criterionId} ist ${criterion.status}, nicht passed.`,
          );
        }
      }
    }
  }

  const assumptionIndex = indexById(assumptions, "assumption", failures);
  for (const assumption of assumptions) {
    const id = text(assumption?.id) ?? "?";
    for (const field of ["statement", "impact", "resolution"]) {
      if (!text(assumption?.[field])) {
        addFailure(
          failures,
          `submission.assumption.${field}`,
          id,
          `${field} fehlt.`,
        );
      }
    }
    for (const ref of list(assumption?.evidence)) {
      if (typeof ref !== "string" || !evidenceIndex.has(ref)) {
        addFailure(
          failures,
          "submission.assumption.evidence_unknown",
          id,
          `evidence ${String(ref)} ist nicht deklariert.`,
        );
      }
    }
  }

  // A claim may cite evidence without naming a criterion; the bytes still have
  // to resolve. A claim that names a criterion additionally has to match the
  // verdict from this exact run.
  const summary = {
    claims: claims.length,
    assumptions: assumptions.length,
    evidence: evidence.length,
    evidence_checked: evidenceChecked,
    claims_with_criteria: claimsWithCriteria,
    assumptions_with_evidence: assumptions.filter(
      (item) => list(item?.evidence).length > 0,
    ).length,
    claim_ids: claimIndex.size,
    assumption_ids: assumptionIndex.size,
    evidence_ids: evidenceIndex.size,
  };
  return { ok: failures.length === 0, failures, summary };
}

function emptyReportSummary() {
  return {
    claims: 0,
    assumptions: 0,
    evidence: 0,
    evidence_checked: 0,
    claims_with_criteria: 0,
    assumptions_with_evidence: 0,
    claim_ids: 0,
    assumption_ids: 0,
    evidence_ids: 0,
  };
}

async function runRebuildChecks({
  packageRoot,
  rebuildRoot,
  domPath = null,
  routeSweepPath = null,
}) {
  const info = await stat(rebuildRoot).catch(() => null);
  if (!info?.isDirectory()) {
    throw new SubmissionError(`Rebuild ist kein Verzeichnis: ${rebuildRoot}`, {
      code: "submission.rebuild.directory",
    });
  }
  const work = await mkdtemp(join(tmpdir(), "rea-submission-"));
  try {
    // Preserve the rebuild's own files so structure criteria can see them, then
    // overlay the package's reference evidence. The DOM check is answered by the
    // rebuilt page, never by the package's stored surface.
    for (const name of await readdir(rebuildRoot)) {
      await cp(join(rebuildRoot, name), join(work, name), {
        recursive: true,
        force: true,
      });
    }
    for (const directory of ["evidence", "surface", "source/web/assets"]) {
      const source = join(packageRoot, directory);
      if (existsSync(source)) {
        await cp(source, join(work, directory), {
          recursive: true,
          force: true,
        });
      }
    }
    await mkdir(join(work, "surface"), { recursive: true });
    const domSource = domPath
      ? resolve(domPath)
      : join(rebuildRoot, "index.html");
    if (!existsSync(domSource)) {
      throw new SubmissionError(
        `Rebuild enthält kein index.html und --dom wurde nicht gesetzt: ${domSource}`,
        { code: "submission.rebuild.dom" },
      );
    }
    await cp(domSource, join(work, "surface", "dom.html"), {
      force: true,
    });
    if (routeSweepPath) {
      await mkdir(join(work, "evidence"), { recursive: true });
      await cp(
        routeSweepPath,
        join(work, "evidence", "rebuild-route-sweep.json"),
        {
          force: true,
        },
      );
    }
    return await runFidelity({ package: packageRoot, rebuild: work });
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

function uniqueFailures(failures) {
  const seen = new Set();
  return failures.filter((item) => {
    const key = `${item.code}\u0000${item.subject ?? ""}\u0000${item.detail ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Runs the complete submission verification and returns a durable receipt.
 * It does not write the receipt; the CLI owns that side effect.
 */
export async function verifySubmission({
  packageRoot,
  rebuildRoot,
  reportPath,
  routeSweepPath = null,
  domPath = null,
  generatedAt = new Date().toISOString(),
} = {}) {
  const packageInfo = await stat(packageRoot).catch(() => null);
  if (!packageInfo?.isDirectory()) {
    throw new SubmissionError(`Paket ist kein Verzeichnis: ${packageRoot}`, {
      code: "submission.package.directory",
    });
  }
  const reportInfo = await stat(reportPath).catch(() => null);
  if (!reportInfo?.isFile()) {
    throw new SubmissionError(`agent-report.json fehlt: ${reportPath}`, {
      code: "submission.report.missing",
    });
  }
  const report = await readJson(reportPath);
  if (!report) {
    throw new SubmissionError("agent-report.json ist kein gültiges JSON", {
      code: "submission.report.json",
    });
  }

  const failures = [];
  const packageCheck = await verifyPackageDir(packageRoot);
  for (const violation of list(packageCheck.violations)) {
    addFailure(
      failures,
      violation.code ?? "package.violation",
      violation.subject,
      violation.detail,
    );
  }

  const manifest = (await readJson(join(packageRoot, "MANIFEST.json"))) ?? null;
  const blueprint =
    (await readJson(join(packageRoot, "blueprint.json"))) ?? null;
  const inventory =
    (await readJson(join(packageRoot, "surface/site-routes.json"))) ?? null;
  const expectedRoutes = routePaths(inventory);
  const manifestSha256 = await hashFile(join(packageRoot, "MANIFEST.json"));
  const reportDir = dirname(resolve(reportPath));

  let sweepPath = routeSweepPath ? resolve(routeSweepPath) : null;
  if (!sweepPath && typeof report?.route_sweep?.path === "string") {
    const relative = safeRelativePath(report.route_sweep.path);
    if (relative) sweepPath = resolveInside(reportDir, relative);
  }
  let sweep = null;
  let sweepSha256 = null;
  if (sweepPath) {
    const sweepInfo = await stat(sweepPath).catch(() => null);
    if (!sweepInfo?.isFile()) {
      addFailure(
        failures,
        "submission.route_sweep.missing",
        "route_sweep",
        `Routen-Sweep fehlt: ${sweepPath}`,
      );
    } else {
      sweep = await readJson(sweepPath);
      if (!sweep) {
        addFailure(
          failures,
          "submission.route_sweep.json",
          "route_sweep",
          "Routen-Sweep ist kein gültiges JSON.",
        );
      }
      sweepSha256 = await hashFile(sweepPath);
    }
  } else if (expectedRoutes.length > 0) {
    addFailure(
      failures,
      "submission.route_sweep.missing",
      "route_sweep",
      "Für das Routen-Inventar wurde kein Routen-Sweep übergeben.",
    );
  }

  let fidelity = null;
  let fidelityFailure = null;
  if (packageCheck.ok) {
    try {
      fidelity = await runRebuildChecks({
        packageRoot,
        rebuildRoot,
        domPath,
        routeSweepPath: sweepPath,
      });
    } catch (error) {
      fidelityFailure = {
        code: error?.code ?? "submission.rebuild.failed",
        subject: "rebuild",
        detail: error?.message ?? String(error),
      };
    }
  }

  const reportCheck = await validateAgentReport({
    report,
    packageRoot,
    rebuildRoot,
    reportDir,
    manifest,
    blueprint,
    manifestSha256,
    criteria: fidelity?.criteria ?? [],
    routeSweepSha256: sweepSha256,
    expectedRoutes,
  });
  failures.push(...reportCheck.failures);

  const sweepCheck = validateRouteSweep(sweep, expectedRoutes);
  failures.push(...sweepCheck.failures);

  if (!fidelity) {
    failures.push(
      fidelityFailure ?? {
        code: "submission.fidelity.missing",
        subject: "rebuild",
        detail: "Der Rebuild-Harness wurde nicht ausgeführt.",
      },
    );
  } else if (fidelity.verdict !== "pass") {
    addFailure(
      failures,
      "submission.fidelity.failed",
      "rebuild",
      `Rebuild-Bericht ist ${fidelity.verdict}; ${fidelity.summary.failed} fehlgeschlagen, ${fidelity.summary.skipped} skipped, ${fidelity.summary.unexecutable} unexecutable.`,
    );
  }

  const allFailures = uniqueFailures(failures);
  const pass =
    packageCheck.ok &&
    reportCheck.ok &&
    sweepCheck.ok &&
    fidelity?.verdict === "pass" &&
    allFailures.length === 0;
  const reportSha256 = await hashFile(reportPath);
  return {
    schema: SUBMISSION_RECEIPT_SCHEMA,
    schema_version: SUBMISSION_RECEIPT_SCHEMA_VERSION,
    generated_at: generatedAt,
    package: {
      id: blueprint?.id ?? null,
      manifest_sha256: manifestSha256,
      files: packageCheck.files.length,
    },
    submission: {
      report: basename(reportPath),
      report_sha256: reportSha256,
      route_sweep: sweepPath ? basename(sweepPath) : null,
      route_sweep_sha256: sweepSha256,
    },
    verdict: pass ? "pass" : "fail",
    package_check: {
      ok: packageCheck.ok,
      files: packageCheck.files.length,
      references: packageCheck.references,
      claims: packageCheck.claims,
      gate: packageCheck.gate,
      violations: packageCheck.violations,
    },
    rebuild: fidelity
      ? {
          verdict: fidelity.verdict,
          summary: fidelity.summary,
          package: fidelity.package,
        }
      : null,
    route_sweep: sweepCheck,
    agent_report: reportCheck.summary,
    failures: allFailures,
  };
}

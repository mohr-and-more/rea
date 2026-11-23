import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "vitest";
import { buildBlueprint } from "../blueprint.mjs";
import { fidelityAudit } from "./corpus/fidelity-audit.mjs";
import { runFidelity } from "./fidelity.mjs";
import { FIDELITY_PROOFS } from "./proofs.mjs";
import { runAcceptance } from "./run-acceptance.mjs";
import { FIDELITY_SCOPE_FILE } from "./scope.mjs";
import { transcriptClient } from "./transcript-client.mjs";

const FIXTURE = fileURLToPath(
  new URL("./corpus/web-fixture/", import.meta.url),
);
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const run = promisify(execFile);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function buildCase() {
  const artifactsDir = await mkdtemp(join(tmpdir(), "rea-corpus-package-"));
  const result = await buildBlueprint({
    kind: "web",
    target: "https://shop.test/",
    input: { web: { capture: join(FIXTURE, "blueprint", "capture.json") } },
    artifactsDir,
    includeSources: false,
    reaVersion: "corpus",
    audit: await fidelityAudit(ROOT),
    onProgress: () => {},
  });
  const rebuild = await mkdtemp(join(tmpdir(), "rea-corpus-rebuild-"));
  await cp(join(FIXTURE, "rebuild"), rebuild, { recursive: true });
  const acceptance = JSON.parse(
    await readFile(join(result.dir, "acceptance.json"), "utf8"),
  );
  const expected = JSON.parse(
    await readFile(join(FIXTURE, "expected.json"), "utf8"),
  );
  return { result, rebuild, acceptance, expected };
}

test("the corpus case reproduces its expected verdict", async () => {
  const { result, rebuild, acceptance, expected } = await buildCase();
  assert.equal(acceptance.checks.length > 0, true);
  const report = await runFidelity({
    package: result.dir,
    rebuild,
    expectations: expected,
  });
  assert.equal(report.verdict, expected.verdict);
  assert.equal(report.package.id, result.blueprintId);
  for (const criterion of report.criteria) {
    if (criterion.status !== "failed") {
      assert.equal(criterion.classification, undefined, criterion.id);
      continue;
    }
    assert.equal(
      expected.classification[criterion.id],
      criterion.classification,
      criterion.id,
    );
  }
});

test("deleting one rebuild file flips the verdict but keeps the classification", async () => {
  const { result, rebuild, acceptance, expected } = await buildCase();
  const domCheck = acceptance.checks.find(
    (check) =>
      check.fixture === "surface/dom.html" && check.kind === "structure",
  );
  assert.equal(Boolean(domCheck), true, "corpus needs a dom.html check");
  assert.equal(
    expected.classification[domCheck.id],
    "rebuild-defect",
    "the corpus must mark this criterion as a rebuild defect",
  );
  await rm(join(rebuild, "surface", "dom.html"));
  const report = await runFidelity({
    package: result.dir,
    rebuild,
    expectations: expected,
  });
  assert.equal(report.verdict, "fail");
  assert.equal(report.summary.failed >= 1, true);
  const failed = report.criteria.find((item) => item.id === domCheck.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.classification, "rebuild-defect");
});

test("the corpus package passes the gate without allowIncomplete", async () => {
  const { result } = await buildCase();
  assert.deepEqual(result.violations, []);
  assert.equal(result.blueprint.gate.ok, true);
  assert.equal(result.blueprint.closure.covered > 0, true);
  assert.equal(result.blueprint.gate.coverage, result.blueprint.closure.ratio);
  for (const denominator of result.ledger.denominators) {
    assert.equal(denominator.items > 0, true, denominator.class);
  }
  // The audit claim adds no ledger unit: re-verifying the package is not a
  // route, node or request the capture should have covered.
  assert.equal(
    result.ledger.denominators.reduce((sum, item) => sum + item.items, 0),
    20,
  );
  // Packaging the rebuild adds no ledger unit: the denominator still counts
  // what the capture should cover, and the open points stay O1-O3.
  assert.deepEqual(
    result.blueprint.open_questions.map((question) => question.id),
    ["O1", "O2", "O3"],
  );
  assert.equal(result.blueprint.ceiling.ceiling, "executed");
  const packaged = new Set(result.manifest.files.map((entry) => entry.path));
  for (const path of [
    "audit/rebuild/index.html",
    "audit/scripts/reproduce-fidelity.mjs",
    "audit/ui/blueprint/scope.mjs",
    FIDELITY_SCOPE_FILE,
  ]) {
    assert.equal(packaged.has(path), true, `${path} ships with the package`);
  }
  assert.equal(
    packaged.has("audit/ui/blueprint/package-parts.mjs"),
    false,
    "the reproducer must not pull the whole package-parts module",
  );
  const audit = result.blueprint.claims.find(
    (claim) => claim.id === "web.fidelity.rebuild",
  );
  assert.equal(
    Boolean(audit),
    true,
    "the corpus package carries its audit claim",
  );
  assert.equal(audit.kind, "observed");
  assert.equal(audit.ceiling, "executed");
  assert.equal(audit.evidence[0].path, "audit/fidelity-report.json");
  assert.match(audit.evidence[0].sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(audit.evidence[0].selector, { type: "whole" });
  assert.match(
    audit.statement,
    /Originalartefakt war nicht zugänglich/,
    "the claim itself must name the missing original",
  );
  assert.match(audit.statement, /nicht Gleichheit mit dem Original/);
  assert.equal(audit.limits.length, 3);
  assert.equal(
    audit.limits.some((limit) => /scope/.test(limit)),
    true,
    "the claim must point at the report's declared scope",
  );
  assert.equal(
    audit.limits.some((limit) => /Rebuild und Reproduktionsskript/.test(limit)),
    true,
  );
  assert.equal(
    audit.limits.some((limit) => /fidelity-scope\.json/.test(limit)),
    true,
    "the claim must name the separately checked scope artifact",
  );
  const fidelityProof = FIDELITY_PROOFS.find(
    (proof) => proof.id === "rebuild-criterion",
  );
  assert.deepEqual(
    fidelityProof.expect.criteria,
    [audit.falsifier],
    "the proof must falsify the criterion the audit claim names",
  );

  // The boundary must be readable from the archive itself: report, claim and
  // README carry the same declaration of what the run proves.
  const report = JSON.parse(
    await readFile(join(result.dir, "audit", "fidelity-report.json"), "utf8"),
  );
  const packagedScope = JSON.parse(
    await readFile(join(result.dir, FIDELITY_SCOPE_FILE), "utf8"),
  );
  assert.deepEqual(report.scope, packagedScope);
  assert.equal(
    report.scope.basis,
    "ausschließlich aus den Dokumenten dieses Pakets abgeleitet",
  );
  assert.equal(report.scope.original_accessible, false);
  assert.equal(
    report.scope.does_not_prove.some((text) => /Gleichheit/.test(text)),
    true,
  );
  assert.match(report.scope.proves, /reproduziert/);
  const readme = await readFile(join(result.dir, "README.txt"), "utf8");
  assert.match(readme, /Original zugänglich: nein/);
  assert.match(readme, /Nicht belegt: .*Gleichheit mit dem Originalartefakt/);
  const auditReadmeText = await readFile(
    join(result.dir, "audit", "README.md"),
    "utf8",
  );
  assert.match(auditReadmeText, /Original zugänglich: nein/);
  assert.match(auditReadmeText, /Gleichheit mit dem Original/);
  const blueprintDoc = await readFile(join(result.dir, "BLUEPRINT.md"), "utf8");
  assert.match(blueprintDoc, /Originalartefakt war nicht zugänglich/);
});

test("the packaged rebuild reproduces the fidelity report with node alone", async () => {
  const { result } = await buildCase();
  const cli = join(result.dir, "audit", "scripts", "reproduce-fidelity.mjs");
  const positive = await run(process.execPath, [cli, "."], {
    cwd: result.dir,
  });
  assert.match(positive.stdout, /Bericht reproduziert/);
  assert.match(positive.stdout, /pass/);

  // A tampered package must not reproduce: the manifest check rejects it before
  // any criterion is reported as passed.
  await writeFile(
    join(result.dir, "audit", "rebuild", "index.html"),
    "<html></html>",
  );
  const failure = await run(process.execPath, [cli, "."], {
    cwd: result.dir,
  }).then(
    () => null,
    (error) => error,
  );
  assert.equal(failure?.code, 1);
});

test("the rebuild-criterion proof fails a criterion after the manifest is resealed", async () => {
  const { result } = await buildCase();
  const proof = FIDELITY_PROOFS.find((item) => item.id === "rebuild-criterion");
  assert.equal(Boolean(proof), true);
  const report = JSON.parse(
    await readFile(join(result.dir, "audit", "fidelity-report.json"), "utf8"),
  );
  for (const id of proof.expect.criteria) {
    assert.equal(
      report.criteria.find((criterion) => criterion.id === id)?.status,
      "passed",
      `${id} starts green`,
    );
  }

  const outRoot = await mkdtemp(join(tmpdir(), "rea-corpus-fidelity-proof-"));
  const out = join(outRoot, "package");
  const mutation = await run(
    process.execPath,
    [join(result.dir, "audit", "mutate.mjs"), result.dir, proof.id, out],
    { cwd: result.dir },
  );
  assert.match(mutation.stdout, /rebuild-criterion/);
  assert.match(mutation.stdout, /Kriterien: acceptance\.criterion\./);
  const relative = "audit/rebuild/surface/dom.html";
  const original = await readFile(join(result.dir, relative));
  const changed = await readFile(join(out, relative));
  assert.notDeepEqual(changed, original);
  // The defect must be sealed, otherwise the manifest check would fail first
  // and the proof would say nothing about criterion execution.
  const manifest = JSON.parse(
    await readFile(join(out, "MANIFEST.json"), "utf8"),
  );
  const entry = manifest.files.find((file) => file.path === relative);
  assert.equal(Boolean(entry), true, `${relative} stays manifest-listed`);
  assert.equal(entry.sha256, sha256(changed));

  const cli = join(out, "audit", "scripts", "reproduce-fidelity.mjs");
  const failure = await run(process.execPath, [cli, "."], {
    cwd: out,
  }).then(
    () => null,
    (error) => error,
  );
  assert.equal(failure?.code, 1);
  const output = `${failure.stdout ?? ""}${failure.stderr ?? ""}`;
  assert.equal(
    output.includes("manifest.hash_mismatch"),
    false,
    "the resealed package must fail on a criterion, not on its seal",
  );
  for (const id of proof.expect.criteria) {
    assert.equal(
      output.includes(id),
      true,
      `${id} is reported as failed: ${output}`,
    );
  }

  const shipped = JSON.parse(
    await readFile(join(out, "audit", "proofs.json"), "utf8"),
  );
  assert.deepEqual(shipped.fidelity_proofs, [
    {
      id: proof.id,
      defect: proof.defect,
      expect: { exit: 1, criteria: [...proof.expect.criteria] },
    },
  ]);
  assert.match(
    await readFile(join(out, "audit", "README.md"), "utf8"),
    /rebuild-criterion/,
  );
});

test("the packaged reproducer refuses a drifted scope or README", async () => {
  const scopeCase = await buildCase();
  const scopePath = join(scopeCase.result.dir, FIDELITY_SCOPE_FILE);
  const scope = JSON.parse(await readFile(scopePath, "utf8"));
  await writeFile(
    scopePath,
    `${JSON.stringify({ ...scope, basis: `${scope.basis} (geändert)` }, null, 2)}\n`,
  );
  const scopeFailure = await run(
    process.execPath,
    [
      join(scopeCase.result.dir, "audit", "scripts", "reproduce-fidelity.mjs"),
      ".",
    ],
    { cwd: scopeCase.result.dir },
  ).then(
    () => null,
    (error) => error,
  );
  assert.equal(scopeFailure?.code, 1);
  assert.match(scopeFailure.stderr, /Scope-Erklärung/);

  const reportCase = await buildCase();
  const reportPath = join(
    reportCase.result.dir,
    "audit",
    "fidelity-report.json",
  );
  const expected = JSON.parse(await readFile(reportPath, "utf8"));
  expected.scope.basis = `${expected.scope.basis} (geändert)`;
  await writeFile(reportPath, `${JSON.stringify(expected, null, 2)}\n`);
  const reportFailure = await run(
    process.execPath,
    [
      join(reportCase.result.dir, "audit", "scripts", "reproduce-fidelity.mjs"),
      ".",
    ],
    { cwd: reportCase.result.dir },
  ).then(
    () => null,
    (error) => error,
  );
  assert.equal(reportFailure?.code, 1);
  assert.match(reportFailure.stderr, /Scope-Erklärung/);

  const readmeCase = await buildCase();
  const readmePath = join(readmeCase.result.dir, "README.txt");
  const readme = await readFile(readmePath, "utf8");
  const changed = readme.replace(
    "Original zugänglich: nein",
    "Original zugänglich: ja",
  );
  assert.notEqual(changed, readme);
  await writeFile(readmePath, changed);
  const readmeFailure = await run(
    process.execPath,
    [
      join(readmeCase.result.dir, "audit", "scripts", "reproduce-fidelity.mjs"),
      ".",
    ],
    { cwd: readmeCase.result.dir },
  ).then(
    () => null,
    (error) => error,
  );
  assert.equal(readmeFailure?.code, 1);
  assert.match(readmeFailure.stderr, /README\.txt/);
});

test("every file the mandatory build order names is part of the package", async () => {
  const { result } = await buildCase();
  const manifest = JSON.parse(
    await readFile(join(result.dir, "MANIFEST.json"), "utf8"),
  );
  const packaged = new Set(manifest.files.map((entry) => entry.path));
  const named = result.blueprint.reconstruction.flatMap((step) => step.inputs);
  for (const input of named) {
    const path = String(input).split("#")[0];
    if (!path.includes("/")) continue;
    assert.equal(
      packaged.has(path),
      true,
      `build order names ${path}, but the package does not contain it`,
    );
  }
  // The flows name the step they belong to; an empty step told a rebuild nothing.
  const flows = JSON.parse(
    await readFile(join(result.dir, "flows", "flows.json"), "utf8"),
  );
  for (const flow of flows.flows.filter(
    (entry) => entry.action === "rebuild",
  )) {
    assert.equal(flow.step.length > 0, true, `${flow.id} names no step`);
  }
});

test("an http check goes red when the transcript disagrees", async () => {
  const { rebuild, acceptance } = await buildCase();
  const capture = JSON.parse(
    await readFile(join(FIXTURE, "blueprint", "capture.json"), "utf8"),
  );
  const api = acceptance.checks.find(
    (check) => check.kind === "http" && check.requests?.length > 0,
  );
  assert.equal(Boolean(api), true, "corpus needs a request-level http check");

  const green = await runAcceptance({
    file: acceptance,
    root: rebuild,
    request: transcriptClient(capture),
  });
  assert.equal(
    green.verdicts.find((verdict) => verdict.id === api.id).status,
    "passed",
  );

  const tampered = structuredClone(capture);
  for (const item of tampered.events.items) {
    if (item.kind === "response") item.status = 500;
  }
  const red = await runAcceptance({
    file: acceptance,
    root: rebuild,
    request: transcriptClient(tampered),
  });
  const verdict = red.verdicts.find((item) => item.id === api.id);
  assert.equal(verdict.status, "failed");
  assert.equal(
    verdict.detail.includes("500") || verdict.detail.includes("2"),
    true,
  );

  const blind = await runAcceptance({
    file: acceptance,
    root: rebuild,
    request: transcriptClient({ steps: [], events: { items: [] } }),
  });
  assert.equal(
    blind.verdicts.find((item) => item.id === api.id).status,
    "failed",
  );
});

test("the storage criterion goes red when the rebuild ships no storage record", async () => {
  const { rebuild, acceptance, expected } = await buildCase();
  const storage = acceptance.checks.find(
    (check) =>
      check.kind === "structure" &&
      check.paths?.includes("surface/storage.json"),
  );
  assert.equal(Boolean(storage), true, "corpus needs the storage check");
  await rm(join(rebuild, "surface", "storage.json"));
  const report = await runFidelity({
    package: (await buildCase()).result.dir,
    rebuild,
    expectations: expected,
  });
  assert.equal(report.verdict, "fail");
  const verdict = report.criteria.find((item) => item.id === storage.id);
  assert.equal(verdict.status, "failed");
  assert.equal(verdict.detail.includes("surface/storage.json"), true);
});

test("the package ships the derived accessibility and storage records", async () => {
  const { result, acceptance } = await buildCase();
  const accessibility = await readFile(
    join(result.dir, "surface", "accessibility.txt"),
    "utf8",
  );
  assert.equal(accessibility.includes("derived"), true);
  assert.equal(
    accessibility.includes("# Kaufen") || accessibility.includes("Kaufen"),
    true,
  );
  const storage = JSON.parse(
    await readFile(join(result.dir, "surface", "storage.json"), "utf8"),
  );
  assert.equal(storage.observed, false);
  assert.equal(storage.local_storage.length, 0);
  const derived = result.blueprint.evidence
    .filter((entry) => entry.derived === true)
    .map((entry) => entry.path)
    .sort();
  assert.deepEqual(derived, [
    "capture/provenance.json",
    "capture/raw-capture.json",
    "evidence/service-inventory.json",
    "surface/accessibility.txt",
    "surface/storage.json",
  ]);
  // All five declared criteria stay criteria; the storage one is a criterion with
  // its own check and a ledger gap, not a boundary that replaced it.
  assert.equal(result.blueprint.acceptance.length, 5);
  assert.deepEqual(result.blueprint.boundaries, []);
  const storageCriterion = result.blueprint.acceptance.find((criterion) =>
    criterion.includes("Local Storage"),
  );
  assert.equal(Boolean(storageCriterion), true);
  assert.equal(
    result.blueprint.criterion_gaps.some(
      (gap) => gap.criterion === storageCriterion,
    ),
    true,
  );
  const storageCheck = acceptance.checks.find(
    (check) =>
      check.kind === "structure" &&
      check.paths?.includes("surface/storage.json") &&
      check.criterion === storageCriterion,
  );
  assert.equal(Boolean(storageCheck), true);
  const kinds = new Set(acceptance.checks.map((check) => check.kind));
  assert.equal(kinds.has("http"), true);
  assert.equal(kinds.has("dom"), true);
});

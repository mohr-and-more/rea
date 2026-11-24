import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "vitest";
import { buildBlueprint } from "../blueprint.mjs";
import { fidelityAudit } from "./corpus/fidelity-audit.mjs";
import {
  AGENT_REPORT_SCHEMA,
  SUBMISSION_RECEIPT_SCHEMA,
  validateAgentReport,
  validateRouteSweep,
  verifySubmission,
} from "./submission.mjs";

const FIXTURE = fileURLToPath(
  new URL("./corpus/web-fixture/", import.meta.url),
);
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const run = promisify(execFile);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const validDomHash = () => "a".repeat(64);

async function buildCase() {
  const artifactsDir = await mkdtemp(join(tmpdir(), "rea-submission-package-"));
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
  const rebuild = await mkdtemp(join(tmpdir(), "rea-submission-rebuild-"));
  await cp(join(FIXTURE, "rebuild"), rebuild, { recursive: true });
  const submission = await mkdtemp(join(tmpdir(), "rea-submission-report-"));
  return { result, rebuild, submission };
}

function reportFor({ blueprintId, manifestSha256, evidence }) {
  return {
    schema: AGENT_REPORT_SCHEMA,
    schema_version: 1,
    package: { id: blueprintId, manifest_sha256: manifestSha256 },
    agent: { name: "submission-test", model: "test" },
    claims: [
      {
        id: "claim.rebuild.start",
        statement: "Der Rebuild enthält die Startseite.",
        evidence: evidence.map((item) => item.id),
      },
    ],
    assumptions: [],
    evidence,
  };
}

test("the one-command verifier signs package, rebuild, report and receipt", async () => {
  const { result, rebuild, submission } = await buildCase();
  try {
    const report = reportFor({
      blueprintId: result.blueprintId,
      manifestSha256: sha256(await readFile(join(result.dir, "MANIFEST.json"))),
      evidence: [
        {
          id: "rebuild.index",
          origin: "rebuild",
          path: "index.html",
          sha256: sha256(await readFile(join(rebuild, "index.html"))),
          note: "Startseite des geprüften Rebuilds.",
        },
      ],
    });
    const reportPath = join(submission, "agent-report.json");
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    const cli = join(result.dir, "audit", "scripts", "verify-submission.mjs");
    const { stdout } = await run(
      process.execPath,
      [cli, result.dir, rebuild, reportPath],
      { cwd: result.dir, timeout: 20_000 },
    );
    assert.match(stdout, /Submission: PASS/);
    const receipt = JSON.parse(
      await readFile(join(submission, "submission-receipt.json"), "utf8"),
    );
    assert.equal(receipt.schema, SUBMISSION_RECEIPT_SCHEMA);
    assert.equal(receipt.verdict, "pass");
    assert.equal(receipt.package.id, result.blueprintId);
    assert.equal(
      receipt.package.manifest_sha256,
      report.package.manifest_sha256,
    );
    assert.equal(
      receipt.submission.report_sha256,
      sha256(await readFile(reportPath)),
    );
    assert.equal(receipt.rebuild.verdict, "pass");
    assert.equal(receipt.agent_report.claims, 1);
    assert.equal(receipt.agent_report.evidence_checked, 1);
    assert.equal(receipt.route_sweep.applicable, false);
    assert.deepEqual(receipt.failures, []);

    // The same call through the module API must agree with the CLI receipt.
    const direct = await verifySubmission({
      packageRoot: result.dir,
      rebuildRoot: rebuild,
      reportPath,
    });
    assert.equal(direct.verdict, "pass");
    assert.equal(
      direct.package.manifest_sha256,
      receipt.package.manifest_sha256,
    );
  } finally {
    await rm(result.dir, { recursive: true, force: true });
    await rm(rebuild, { recursive: true, force: true });
    await rm(submission, { recursive: true, force: true });
  }
});

test("report evidence is resolved by origin and every digest is recomputed", async () => {
  const root = await mkdtemp(join(tmpdir(), "rea-submission-contract-"));
  try {
    const packageRoot = join(root, "package");
    const rebuildRoot = join(root, "rebuild");
    const reportDir = join(root, "submission");
    await mkdir(join(packageRoot, "evidence"), { recursive: true });
    await mkdir(rebuildRoot, { recursive: true });
    await mkdir(reportDir, { recursive: true });
    const packageBytes = Buffer.from("package evidence\n");
    const rebuildBytes = Buffer.from("rebuild evidence\n");
    const submissionBytes = Buffer.from("submission evidence\n");
    await writeFile(join(packageRoot, "evidence", "package.txt"), packageBytes);
    await writeFile(join(packageRoot, "blueprint.json"), '{"id":"bp-test"}\n');
    await writeFile(
      join(packageRoot, "MANIFEST.json"),
      `${JSON.stringify({
        files: [{ path: "evidence/package.txt", sha256: sha256(packageBytes) }],
      })}\n`,
    );
    await writeFile(join(rebuildRoot, "build.txt"), rebuildBytes);
    await writeFile(join(reportDir, "notes.txt"), submissionBytes);
    const sweep = {
      routes: [
        {
          path: "/",
          status: 200,
          dom_sha256: validDomHash(),
          error: null,
        },
        {
          path: "/orders/",
          status: 200,
          dom_sha256: validDomHash(),
          error: null,
        },
      ],
      summary: { total: 2, ok: 2, failed: 0 },
    };
    const sweepPath = join(reportDir, "sweep.json");
    await writeFile(sweepPath, `${JSON.stringify(sweep)}\n`);
    const manifest = JSON.parse(
      await readFile(join(packageRoot, "MANIFEST.json"), "utf8"),
    );
    const manifestSha256 = sha256(
      await readFile(join(packageRoot, "MANIFEST.json")),
    );
    const report = {
      schema: AGENT_REPORT_SCHEMA,
      schema_version: 1,
      package: { id: "bp-test", manifest_sha256: manifestSha256 },
      agent: { name: "contract-test" },
      route_sweep: {
        path: "sweep.json",
        sha256: sha256(await readFile(sweepPath)),
      },
      claims: [
        {
          id: "claim.contract",
          statement: "Alle drei Evidenzursprünge sind auflösbar.",
          criteria: ["check.one"],
          evidence: ["package.one", "rebuild.one", "submission.one"],
        },
      ],
      assumptions: [
        {
          id: "assumption.contract",
          statement: "Ein Test reicht für den Vertrag.",
          impact: "Nur diese Prüfung wird belegt.",
          resolution: "Weitere Evidenz im echten Report ergänzen.",
          evidence: ["package.one"],
        },
      ],
      evidence: [
        {
          id: "package.one",
          origin: "package",
          path: "evidence/package.txt",
          sha256: sha256(packageBytes),
        },
        {
          id: "rebuild.one",
          origin: "rebuild",
          path: "build.txt",
          sha256: sha256(rebuildBytes),
        },
        {
          id: "submission.one",
          origin: "submission",
          path: "notes.txt",
          sha256: sha256(submissionBytes),
        },
      ],
    };
    const options = {
      report,
      packageRoot,
      rebuildRoot,
      reportDir,
      manifest,
      blueprint: { id: "bp-test" },
      manifestSha256,
      criteria: [{ id: "check.one", status: "passed" }],
      routeSweepSha256: sha256(await readFile(sweepPath)),
      expectedRoutes: ["/", "/orders/"],
    };
    const valid = await validateAgentReport(options);
    assert.equal(valid.ok, true, JSON.stringify(valid.failures));
    assert.equal(valid.summary.evidence_checked, 3);
    assert.equal(valid.summary.claims_with_criteria, 1);

    const wrongHash = structuredClone(report);
    wrongHash.evidence[1].sha256 = "0".repeat(64);
    const wrong = await validateAgentReport({ ...options, report: wrongHash });
    assert.equal(wrong.ok, false);
    assert.equal(
      wrong.failures.some(
        (item) => item.code === "submission.evidence.hash_mismatch",
      ),
      true,
    );

    const unknownEvidence = structuredClone(report);
    unknownEvidence.claims[0].evidence.push("missing.evidence");
    const unknown = await validateAgentReport({
      ...options,
      report: unknownEvidence,
    });
    assert.equal(
      unknown.failures.some(
        (item) => item.code === "submission.claim.evidence_unknown",
      ),
      true,
    );

    const unknownCriterion = structuredClone(report);
    unknownCriterion.claims[0].criteria[0] = "check.missing";
    const missingCriterion = await validateAgentReport({
      ...options,
      report: unknownCriterion,
    });
    assert.equal(
      missingCriterion.failures.some(
        (item) => item.code === "submission.claim.criterion_unknown",
      ),
      true,
    );

    const failedCriterion = structuredClone(report);
    const criterionFailure = await validateAgentReport({
      ...options,
      report: failedCriterion,
      criteria: [{ id: "check.one", status: "failed" }],
    });
    assert.equal(
      criterionFailure.failures.some(
        (item) => item.code === "submission.claim.criterion_failed",
      ),
      true,
    );

    const wrongManifest = structuredClone(report);
    wrongManifest.package.manifest_sha256 = "0".repeat(64);
    const manifestFailure = await validateAgentReport({
      ...options,
      report: wrongManifest,
    });
    assert.equal(
      manifestFailure.failures.some(
        (item) => item.code === "submission.package.manifest_hash_mismatch",
      ),
      true,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the route sweep must equal the inventory and prove every render", () => {
  const sweep = {
    routes: [
      { path: "/", status: 200, dom_sha256: validDomHash(), error: null },
      {
        path: "/orders/",
        status: 200,
        dom_sha256: validDomHash(),
        error: null,
      },
    ],
    summary: { total: 2, ok: 2, failed: 0 },
  };
  const valid = validateRouteSweep(sweep, ["/", "/orders/"]);
  assert.equal(valid.ok, true, JSON.stringify(valid.failures));
  assert.equal(valid.applicable, true);
  assert.equal(valid.ok_count, 2);

  const missing = validateRouteSweep(
    {
      ...sweep,
      routes: [sweep.routes[0]],
      summary: { total: 1, ok: 1, failed: 0 },
    },
    ["/", "/orders/"],
  );
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ["/orders/"]);
  assert.equal(
    missing.failures.some(
      (item) => item.code === "submission.route_sweep.missing",
    ),
    true,
  );

  const invalid = validateRouteSweep(
    {
      ...sweep,
      routes: [
        { ...sweep.routes[0], status: 500 },
        { ...sweep.routes[1], dom_sha256: "not-a-digest" },
      ],
    },
    ["/", "/orders/"],
  );
  assert.equal(invalid.ok, false);
  assert.equal(invalid.invalid.length, 2);
  assert.equal(
    invalid.failures.some(
      (item) => item.code === "submission.route_sweep.invalid",
    ),
    true,
  );

  const extra = validateRouteSweep(
    {
      ...sweep,
      routes: [
        ...sweep.routes,
        { path: "/extra/", status: 200, dom_sha256: validDomHash() },
      ],
      summary: { total: 3, ok: 3, failed: 0 },
    },
    ["/", "/orders/"],
  );
  assert.equal(extra.ok, false);
  assert.deepEqual(extra.unexpected, ["/extra/"]);
});

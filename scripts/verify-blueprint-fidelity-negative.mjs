#!/usr/bin/env node
/**
 * Verifies the fidelity harness's failure path against the shipped corpus
 * package without touching the working tree.
 *
 * The corpus rebuild is copied to a temporary directory and the start page's
 * h1 element is removed there. Exactly one acceptance criterion must then fail
 * and the harness must classify that failure as a blueprint defect. The real
 * package and the source rebuild are read-only inputs.
 *
 *   npm run blueprint:fidelity:negative
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { VerifierFixture } from "./lib/verifier-fixture.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ARCHIVE = join(ROOT, "dist", "blueprint-1.0.0-corpus.zip");
const SOURCE_REBUILD = join(ROOT, "ui/blueprint/corpus/web-fixture/rebuild");
const SCOPE = join(ROOT, "ui/blueprint/corpus/web-fixture/fidelity/scope.json");
const EXPECTATIONS = join(
  ROOT,
  "ui/blueprint/corpus/web-fixture/expected.json",
);
const FIDELITY_CLI = join(ROOT, "scripts/blueprint-fidelity.mjs");
const FAILED_ID =
  "acceptance.criterion.die-startseite-rendert-mit-denselben-landmarks-b";
const exec = promisify(execFile);

async function runFidelity(args) {
  try {
    const { stdout, stderr } = await exec(
      process.execPath,
      [FIDELITY_CLI, ...args],
      { cwd: ROOT },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    if (typeof error.code === "number") {
      return {
        code: error.code,
        stdout: error.stdout ?? "",
        stderr: error.stderr ?? "",
      };
    }
    throw error;
  }
}

const fixture = await VerifierFixture.open({
  prefix: "rea-fidelity-negative-",
  private: false,
});
const work = fixture.path;
try {
  const rebuild = join(work, "rebuild");
  const reportPath = join(work, "rebuild-report.json");
  await cp(SOURCE_REBUILD, rebuild, { recursive: true });

  const sourceDomPath = join(SOURCE_REBUILD, "surface", "dom.html");
  const sourceDom = await readFile(sourceDomPath, "utf8");
  const copyDomPath = join(rebuild, "surface", "dom.html");
  const copyDom = await readFile(copyDomPath, "utf8");
  const h1 = /<h1\b[^>]*>[\s\S]*?<\/h1>/gi;
  const matches = [...copyDom.matchAll(h1)];
  assert.equal(
    matches.length,
    1,
    `expected exactly one h1 selector in ${copyDomPath}, found ${matches.length}`,
  );
  await writeFile(copyDomPath, copyDom.replace(h1, ""), "utf8");

  const result = await runFidelity([
    "--package",
    ARCHIVE,
    "--rebuild",
    rebuild,
    "--scope",
    SCOPE,
    "--expectations",
    EXPECTATIONS,
    "--out",
    reportPath,
  ]);
  assert.equal(
    result.code,
    1,
    `expected blueprint:fidelity to fail, got exit ${result.code}\n${result.stderr}`,
  );

  const report = JSON.parse(await readFile(reportPath, "utf8"));
  assert.equal(report.verdict, "fail");
  assert.deepEqual(report.summary, {
    passed: 9,
    failed: 1,
    skipped: 0,
    unexecutable: 0,
  });
  const failed = report.criteria.filter(
    (criterion) => criterion.status === "failed",
  );
  assert.equal(failed.length, 1, "exactly one criterion must fail");
  assert.equal(failed[0].id, FAILED_ID);
  assert.equal(failed[0].classification, "blueprint-defect");
  assert.match(failed[0].detail, /^fehlt in surface\/dom\.html: h1$/);

  assert.equal(
    await readFile(sourceDomPath, "utf8"),
    sourceDom,
    "the source rebuild must remain unchanged",
  );

  process.stdout.write(
    `Fidelity-Negativlauf: ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped, ${report.summary.unexecutable} unexecutable\n`,
  );
  process.stdout.write(
    `Kriterium: ${failed[0].id}\nKlassifikation: ${failed[0].classification}\nDetail: ${failed[0].detail}\n`,
  );
} finally {
  await fixture.release();
}

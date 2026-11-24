import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  copyFile,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CHECK = join(ROOT, "scripts", "blueprint-report-check.mjs");
const REPORTS = join(ROOT, "artifacts", "blueprints", "rea-tools");
const run = promisify(execFile);

async function checkReports(reports) {
  try {
    const { stdout } = await run(process.execPath, [
      CHECK,
      "--reports",
      reports,
    ]);
    return { status: 0, result: JSON.parse(stdout) };
  } catch (error) {
    return {
      status: error.code,
      result: JSON.parse(error.stdout),
    };
  }
}

async function copyReports() {
  const directory = await mkdtemp(join(tmpdir(), "rea-report-check-"));
  await mkdir(directory, { recursive: true });
  for (const name of [
    "BUILD-REPORT.json",
    "REBUILD-REPORT.json",
    "REBUILD-FIDELITY.json",
    "REBUILD-FIDELITY.c79c.json",
  ]) {
    await copyFile(join(REPORTS, name), join(directory, name));
  }
  return directory;
}

test("the shipped reports pass the package provenance check", async () => {
  const result = await checkReports(REPORTS);
  assert.equal(result.status, 0, JSON.stringify(result.result));
  assert.equal(result.result.pass, true);
  assert.deepEqual(result.result.problems, []);
});

test("a stale current package hash fails closed", async () => {
  const directory = await copyReports();
  try {
    const path = join(directory, "BUILD-REPORT.json");
    const report = JSON.parse(await readFile(path, "utf8"));
    report.package.sha256 = "0".repeat(64);
    await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);

    const result = await checkReports(directory);
    assert.equal(result.status, 1, JSON.stringify(result.result));
    assert.equal(result.result.pass, false);
    assert.equal(
      result.result.problems.some((problem) =>
        problem.startsWith("BUILD package SHA-256:"),
      ),
      true,
      JSON.stringify(result.result.problems),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

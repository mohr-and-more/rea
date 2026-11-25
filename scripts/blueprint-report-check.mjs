#!/usr/bin/env node
/**
 * Checks that the committed REA reports describe the shipped archive and the
 * latest blueprint-evidence test run.
 *
 * Package rebuilding and integrity belong to blueprint-artifact-check. This
 * check stays on the report boundary: package identity, current/historical
 * claims, screenshot roles and test counts. It never starts a browser and
 * never rewrites a report.
 *
 *   npm run test:blueprint-evidence
 *   node scripts/blueprint-report-check.mjs
 *   node scripts/blueprint-report-check.mjs --package <zip> --reports <dir>
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readZipEntries } from "../ui/blueprint/fidelity.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULTS = Object.freeze({
  package: "artifacts/blueprints/rea-tools/rea-tools-blueprint.zip",
  expected: "ui/blueprint/rea-tools-reproducibility.json",
  reports: "artifacts/blueprints/rea-tools",
  testReceipt: ".cache/blueprint-evidence.json",
});
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function option(args, name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (!value) throw new Error(`${name} braucht einen Wert`);
  return value;
}

function same(problems, label, actual, expected) {
  if (actual !== expected)
    problems.push(
      `${label}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`,
    );
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function main() {
  const args = process.argv.slice(2);
  const packagePath = resolve(
    ROOT,
    option(args, "--package", DEFAULTS.package),
  );
  const expectedPath = resolve(
    ROOT,
    option(args, "--expected", DEFAULTS.expected),
  );
  const reportsDir = resolve(ROOT, option(args, "--reports", DEFAULTS.reports));
  const testReceiptPath = resolve(
    ROOT,
    option(args, "--test-receipt", DEFAULTS.testReceipt),
  );
  const problems = [];

  const [build, rebuild, fidelity, expected, historical, testReceipt] =
    await Promise.all([
      readJson(`${reportsDir}/BUILD-REPORT.json`),
      readJson(`${reportsDir}/REBUILD-REPORT.json`),
      readJson(`${reportsDir}/REBUILD-FIDELITY.json`),
      readJson(expectedPath),
      readJson(`${reportsDir}/REBUILD-FIDELITY.c79c.json`).catch(() => null),
      readJson(testReceiptPath).catch(() => null),
    ]);
  const packageBytes = await readFile(packagePath);
  const packageHash = sha256(packageBytes);
  const entries = readZipEntries(packageBytes);
  const files = new Map(entries.map((entry) => [entry.name, entry.bytes]));
  const blueprint = JSON.parse(files.get("blueprint.json").toString("utf8"));

  // The shipped ZIP is the only anchor for current package identity.
  same(problems, "ZIP bytes", packageBytes.length, expected.package?.bytes);
  same(problems, "ZIP SHA-256", packageHash, expected.package?.sha256);
  for (const [label, hash, count] of [
    ["BUILD", build.package?.sha256, build.package?.files],
    ["REBUILD", rebuild.package?.sha256, rebuild.package?.files],
    [
      "FIDELITY",
      fidelity.package?.packaged_zip_sha256,
      fidelity.package?.files,
    ],
  ]) {
    same(problems, `${label} package SHA-256`, hash, packageHash);
    same(problems, `${label} package files`, count, entries.length);
  }
  for (const [label, id] of [
    ["BUILD", build.blueprint_id],
    ["REBUILD", rebuild.package?.blueprint_id],
    ["FIDELITY", fidelity.package?.id],
  ])
    same(problems, `${label} blueprint id`, id, blueprint.id);

  const currentClaims = [
    ["BUILD fidelity", build.fidelity?.historical],
    ["BUILD rebuild", build.rebuild?.historical],
    ["FIDELITY package", fidelity.package?.historical],
    ["REBUILD fidelity lane", rebuild.checks?.fidelity_lane?.historical],
    ["REBUILD route sweep", rebuild.checks?.route_sweep_dom?.historical],
    ["REBUILD scope", rebuild.scope?.historical],
  ];
  for (const [label, historicalValue] of currentClaims)
    same(problems, `${label} current marker`, historicalValue, false);

  const currentPackages = [
    ["BUILD fidelity", build.fidelity?.package_sha256],
    ["BUILD rebuild", build.rebuild?.package_sha256],
    ["REBUILD fidelity lane", rebuild.checks?.fidelity_lane?.package_sha256],
    ["REBUILD route sweep", rebuild.checks?.route_sweep_dom?.package_sha256],
    ["REBUILD scope", rebuild.scope?.package_sha256],
  ];
  for (const [label, hash] of currentPackages)
    same(problems, `${label} package SHA-256`, hash, packageHash);

  // Counts are derived from each other, not pinned here: changing the scope
  // must update the run report rather than a validator constant.
  const criteria = fidelity.criteria?.length;
  const routes = fidelity.route_sweep?.routes;
  same(
    problems,
    "FIDELITY criteria present",
    Number.isInteger(criteria) && criteria > 0,
    true,
  );
  same(
    problems,
    "FIDELITY routes present",
    Number.isInteger(routes) && routes > 0,
    true,
  );
  same(problems, "FIDELITY verdict", fidelity.verdict, "pass");
  same(problems, "FIDELITY passed", fidelity.summary?.passed, criteria);
  same(problems, "FIDELITY failed", fidelity.summary?.failed, 0);
  same(problems, "FIDELITY route status", fidelity.route_sweep?.status, "pass");
  same(problems, "FIDELITY routes ok", fidelity.route_sweep?.ok, routes);
  same(problems, "FIDELITY route failures", fidelity.route_sweep?.failed, 0);

  const checks = rebuild.checks ?? {};
  const historicalChecks = rebuild.scope?.historical_checks ?? [];
  const currentChecks = rebuild.scope?.current_checks ?? [];
  const classified = [...historicalChecks, ...currentChecks];
  same(
    problems,
    "REBUILD check classification",
    [...new Set(classified)].sort().join(","),
    Object.keys(checks).sort().join(","),
  );
  same(
    problems,
    "REBUILD checks listed once",
    new Set(classified).size,
    classified.length,
  );
  for (const [name, check] of Object.entries(checks)) {
    if (historicalChecks.includes(name))
      same(problems, `REBUILD check ${name} history`, check.historical, true);
    else if ("historical" in check)
      same(
        problems,
        `REBUILD check ${name} current marker`,
        check.historical,
        false,
      );
  }
  same(
    problems,
    "REBUILD summary checks",
    rebuild.summary?.checks,
    Object.keys(checks).length,
  );

  for (const name of ["fidelity_lane", "route_sweep_dom"])
    same(problems, `REBUILD ${name} status`, checks[name]?.status, "pass");
  same(
    problems,
    "REBUILD fidelity passed",
    checks.fidelity_lane?.passed,
    fidelity.summary?.passed,
  );
  same(
    problems,
    "REBUILD fidelity failed",
    checks.fidelity_lane?.failed,
    fidelity.summary?.failed,
  );
  same(
    problems,
    "REBUILD route sweep routes",
    checks.route_sweep_dom?.routes,
    routes,
  );
  same(
    problems,
    "REBUILD route sweep matched",
    checks.route_sweep_dom?.matched,
    routes,
  );
  same(
    problems,
    "REBUILD route sweep failed",
    checks.route_sweep_dom?.failed,
    0,
  );

  // The historical run remains addressable but must not masquerade as current.
  if (!historical) {
    problems.push(
      `Historischer Bericht fehlt: ${reportsDir}/REBUILD-FIDELITY.c79c.json`,
    );
  } else {
    same(problems, "historical marker", historical.package?.historical, true);
    same(
      problems,
      "historical package reference",
      rebuild.scope?.historical_package_sha256,
      historical.package?.packaged_zip_sha256,
    );
    same(
      problems,
      "historical package differs from current",
      historical.package?.packaged_zip_sha256 === packageHash,
      false,
    );
  }

  // Screenshot roles are separate: package capture, rebuild and external
  // pixel-diff reference. The last one must never be treated as the package
  // image.
  const packagedScreenshot = files.get("surface/screenshot.png");
  const rebuildScreenshot = files.get("surface/rebuild-screenshot.png");
  const screenshotEvidence = expected.screenshot_evidence ?? {};
  const packagedHash = packagedScreenshot ? sha256(packagedScreenshot) : null;
  const rebuildHash = rebuildScreenshot ? sha256(rebuildScreenshot) : null;
  same(
    problems,
    "packaged screenshot SHA-256",
    packagedHash,
    screenshotEvidence.packaged?.sha256,
  );
  same(
    problems,
    "packaged screenshot bytes",
    packagedScreenshot?.length,
    screenshotEvidence.packaged?.bytes,
  );
  same(
    problems,
    "rebuild screenshot SHA-256",
    rebuildHash,
    screenshotEvidence.rebuild?.sha256,
  );
  same(
    problems,
    "rebuild screenshot bytes",
    rebuildScreenshot?.length,
    screenshotEvidence.rebuild?.bytes,
  );
  for (const [label, hash] of [
    ["BUILD capture", build.capture?.screenshot_sha256],
    ["REBUILD capture", rebuild.capture?.screenshot_sha256],
    ["FIDELITY capture", fidelity.capture?.screenshot_sha256],
  ])
    same(problems, `${label} screenshot`, hash, packagedHash);
  for (const [label, hash] of [
    ["REBUILD capture", rebuild.capture?.screenshots?.rebuild?.sha256],
    ["FIDELITY capture", fidelity.capture?.rebuild_screenshot_sha256],
  ])
    same(problems, `${label} rebuild screenshot`, hash, rebuildHash);
  same(
    problems,
    "pixel reference is external",
    screenshotEvidence.pixel_diff_reference?.packaged,
    false,
  );
  same(
    problems,
    "pixel reference is not package image",
    screenshotEvidence.pixel_diff_reference?.sha256 === packagedHash,
    false,
  );

  // The Vitest receipt is the live source for the report's test counts.
  if (!testReceipt) {
    problems.push(
      `Testlauf fehlt: ${testReceiptPath}; führe npm run test:blueprint-evidence aus.`,
    );
  } else {
    same(problems, "test run success", testReceipt.success, true);
    for (const [label, tests] of [
      ["BUILD", build.tests],
      ["REBUILD", rebuild.checks?.tests],
    ]) {
      same(
        problems,
        `${label} tests passed`,
        tests?.passed,
        testReceipt.numPassedTests,
      );
      same(
        problems,
        `${label} tests failed`,
        tests?.failed,
        testReceipt.numFailedTests,
      );
      same(
        problems,
        `${label} test files`,
        tests?.test_files,
        testReceipt.testResults?.length,
      );
    }
  }

  const result = {
    schema: "rea.blueprint.report-provenance",
    schema_version: 1,
    package: {
      path: packagePath,
      bytes: packageBytes.length,
      sha256: packageHash,
      blueprint_id: blueprint.id,
      entries: entries.length,
    },
    reports: {
      build: "BUILD-REPORT.json",
      rebuild: "REBUILD-REPORT.json",
      fidelity: "REBUILD-FIDELITY.json",
      historical: historical ? "REBUILD-FIDELITY.c79c.json" : null,
    },
    tests: testReceipt
      ? {
          path: testReceiptPath,
          passed: testReceipt.numPassedTests,
          failed: testReceipt.numFailedTests,
          files: testReceipt.testResults?.length ?? null,
        }
      : null,
    pass: problems.length === 0,
    problems,
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.pass ? 0 : 1;
}

main().catch((error) => {
  process.stderr.write(`blueprint-report-check: ${error?.message ?? error}\n`);
  process.exitCode = 1;
});

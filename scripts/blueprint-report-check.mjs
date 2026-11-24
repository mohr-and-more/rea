#!/usr/bin/env node
/**
 * Checks that the versioned REA reports describe the shipped archive.
 *
 * The artifact verifier rebuilds the ZIP and compares the package bytes. This
 * check is deliberately narrower and independent: it reads the committed
 * reports, the ZIP and the committed corpus, and rejects stale ids, hashes,
 * counts, screenshot roles or historical/current labels. It never starts a
 * browser and never rewrites a report.
 *
 *   node scripts/blueprint-report-check.mjs
 *   node scripts/blueprint-report-check.mjs --package <zip> --expected <json>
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
  corpus: "dist/blueprint-1.0.0-corpus.zip",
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

function positiveInteger(value) {
  return Number.isInteger(value) && value > 0;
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
  const corpusPath = resolve(ROOT, option(args, "--corpus", DEFAULTS.corpus));
  const problems = [];

  const build = await readJson(`${reportsDir}/BUILD-REPORT.json`);
  const rebuild = await readJson(`${reportsDir}/REBUILD-REPORT.json`);
  const fidelity = await readJson(`${reportsDir}/REBUILD-FIDELITY.json`);
  const expected = await readJson(expectedPath);
  const packageBytes = await readFile(packagePath);
  const packageHash = sha256(packageBytes);
  const entries = readZipEntries(packageBytes);
  const files = new Map(entries.map((entry) => [entry.name, entry.bytes]));
  const manifest = JSON.parse(files.get("MANIFEST.json").toString("utf8"));
  const blueprint = JSON.parse(files.get("blueprint.json").toString("utf8"));
  const historicalPath = `${reportsDir}/REBUILD-FIDELITY.c79c.json`;
  const historical = await readJson(historicalPath).catch(() => null);

  // Package identity is the anchor for every current report.
  same(problems, "ZIP bytes", packageBytes.length, expected.package?.bytes);
  same(problems, "ZIP SHA-256", packageHash, expected.package?.sha256);
  same(
    problems,
    "MANIFEST + MANIFEST.json files",
    entries.length,
    (manifest.files?.length ?? 0) + 1,
  );
  same(problems, "BUILD package SHA-256", build.package?.sha256, packageHash);
  same(
    problems,
    "BUILD package bytes",
    build.package?.bytes,
    packageBytes.length,
  );
  same(problems, "BUILD package files", build.package?.files, entries.length);
  same(
    problems,
    "BUILD package manifest files",
    build.package?.manifest_files,
    manifest.files?.length,
  );
  same(problems, "BUILD blueprint id", build.blueprint_id, blueprint.id);
  same(
    problems,
    "REBUILD package SHA-256",
    rebuild.package?.sha256,
    packageHash,
  );
  same(
    problems,
    "REBUILD package bytes",
    rebuild.package?.bytes,
    packageBytes.length,
  );
  same(
    problems,
    "REBUILD package files",
    rebuild.package?.files,
    entries.length,
  );
  same(
    problems,
    "REBUILD blueprint id",
    rebuild.package?.blueprint_id,
    blueprint.id,
  );
  same(problems, "FIDELITY package id", fidelity.package?.id, blueprint.id);
  same(
    problems,
    "FIDELITY package SHA-256",
    fidelity.package?.packaged_zip_sha256,
    packageHash,
  );
  same(
    problems,
    "FIDELITY package bytes",
    fidelity.package?.packaged_zip_bytes,
    packageBytes.length,
  );
  same(
    problems,
    "FIDELITY package files",
    fidelity.package?.files,
    entries.length,
  );
  same(
    problems,
    "FIDELITY package manifest files",
    fidelity.package?.manifest_files,
    manifest.files?.length,
  );
  same(
    problems,
    "FIDELITY current marker",
    fidelity.package?.historical,
    false,
  );

  // Current browser/fidelity results must no longer point at the old run.
  same(
    problems,
    "BUILD fidelity current marker",
    build.fidelity?.historical,
    false,
  );
  same(
    problems,
    "BUILD fidelity package",
    build.fidelity?.package_sha256,
    packageHash,
  );
  same(
    problems,
    "BUILD rebuild current marker",
    build.rebuild?.historical,
    false,
  );
  same(
    problems,
    "BUILD rebuild package",
    build.rebuild?.package_sha256,
    packageHash,
  );
  same(problems, "FIDELITY verdict", fidelity.verdict, "pass");
  same(problems, "FIDELITY criteria count", fidelity.criteria?.length, 141);
  same(problems, "FIDELITY passed", fidelity.summary?.passed, 141);
  same(problems, "FIDELITY failed", fidelity.summary?.failed, 0);
  same(problems, "FIDELITY routes", fidelity.route_sweep?.routes, 482);
  same(problems, "FIDELITY route failures", fidelity.route_sweep?.failed, 0);
  same(
    problems,
    "REBUILD fidelity current marker",
    rebuild.checks?.fidelity_lane?.historical,
    false,
  );
  same(
    problems,
    "REBUILD fidelity package",
    rebuild.checks?.fidelity_lane?.package_sha256,
    packageHash,
  );
  same(
    problems,
    "REBUILD route sweep current marker",
    rebuild.checks?.route_sweep_dom?.historical,
    false,
  );
  same(
    problems,
    "REBUILD route sweep package",
    rebuild.checks?.route_sweep_dom?.package_sha256,
    packageHash,
  );
  same(
    problems,
    "REBUILD route sweep total",
    rebuild.checks?.route_sweep_dom?.routes,
    482,
  );
  same(
    problems,
    "REBUILD route sweep failed",
    rebuild.checks?.route_sweep_dom?.failed,
    0,
  );
  same(
    problems,
    "REBUILD scope current marker",
    rebuild.scope?.historical,
    false,
  );
  same(
    problems,
    "REBUILD scope package",
    rebuild.scope?.package_sha256,
    packageHash,
  );

  const checks = Object.keys(rebuild.checks ?? {});
  const listed = [
    ...(rebuild.scope?.historical_checks ?? []),
    ...(rebuild.scope?.current_checks ?? []),
  ];
  same(
    problems,
    "REBUILD check classification",
    [...new Set(listed)].sort().join(","),
    [...checks].sort().join(","),
  );
  same(problems, "REBUILD listed checks", listed.length, checks.length);
  same(
    problems,
    "REBUILD summary checks",
    rebuild.summary?.checks,
    checks.length,
  );

  // The current capture DOM is the package's own DOM size; the browser render
  // is allowed to differ because it is normalized before comparison.
  same(
    problems,
    "BUILD capture DOM bytes",
    build.capture?.dom_bytes,
    blueprint.surface?.dom_bytes,
  );
  same(
    problems,
    "REBUILD capture DOM bytes",
    rebuild.capture?.dom_bytes,
    blueprint.surface?.dom_bytes,
  );
  same(
    problems,
    "FIDELITY capture DOM bytes",
    fidelity.capture?.dom_bytes,
    blueprint.surface?.dom_bytes,
  );
  same(
    problems,
    "REBUILD current render package bytes",
    rebuild.checks?.homepage_dom?.current_render?.package_bytes,
    blueprint.surface?.dom_bytes,
  );
  same(
    problems,
    "REBUILD current render normalized",
    rebuild.checks?.homepage_dom?.current_render?.normalized_equal,
    true,
  );

  // The historical run remains addressable, but must not masquerade as current.
  if (!historical) {
    problems.push(`Historischer Bericht fehlt: ${historicalPath}`);
  } else {
    const historicalHash = historical.package?.packaged_zip_sha256;
    same(problems, "historical marker", historical.package?.historical, true);
    same(
      problems,
      "historical package id",
      historical.package?.id,
      "bp-1813341f4c20c478",
    );
    same(
      problems,
      "historical criteria count",
      historical.criteria?.length,
      141,
    );
    same(
      problems,
      "REBUILD historical package reference",
      rebuild.scope?.historical_package_sha256,
      historicalHash,
    );
  }

  // Screenshot roles are separate: package capture, rebuild and external diff
  // reference. The pixel-diff label is allowed to be stale only when the report
  // says so explicitly.
  const packagedScreenshot = files.get("surface/screenshot.png");
  const rebuildScreenshot = files.get("surface/rebuild-screenshot.png");
  const packagedHash = packagedScreenshot ? sha256(packagedScreenshot) : null;
  const rebuildHash = rebuildScreenshot ? sha256(rebuildScreenshot) : null;
  same(
    problems,
    "package screenshot SHA-256",
    packagedHash,
    expected.screenshot_evidence?.packaged?.sha256,
  );
  same(
    problems,
    "package screenshot bytes",
    packagedScreenshot?.length,
    expected.screenshot_evidence?.packaged?.bytes,
  );
  same(
    problems,
    "rebuild screenshot SHA-256",
    rebuildHash,
    expected.screenshot_evidence?.rebuild?.sha256,
  );
  same(
    problems,
    "rebuild screenshot bytes",
    rebuildScreenshot?.length,
    expected.screenshot_evidence?.rebuild?.bytes,
  );
  same(
    problems,
    "BUILD packaged screenshot",
    build.capture?.screenshot_sha256,
    packagedHash,
  );
  same(
    problems,
    "REBUILD packaged screenshot",
    rebuild.capture?.screenshot_sha256,
    packagedHash,
  );
  same(
    problems,
    "REBUILD rebuild screenshot",
    rebuild.capture?.screenshots?.rebuild?.sha256,
    rebuildHash,
  );
  same(
    problems,
    "FIDELITY packaged screenshot",
    fidelity.capture?.screenshot_sha256,
    packagedHash,
  );
  same(
    problems,
    "FIDELITY rebuild screenshot",
    fidelity.capture?.rebuild_screenshot_sha256,
    rebuildHash,
  );
  same(
    problems,
    "FIDELITY rebuilt screenshot identity",
    rebuildHash,
    expected.screenshot_evidence?.rebuild?.sha256,
  );
  same(
    problems,
    "pixel reference packaged flag",
    expected.screenshot_evidence?.pixel_diff_reference?.packaged,
    false,
  );
  same(
    problems,
    "pixel reference is not package image",
    expected.screenshot_evidence?.pixel_diff_reference?.sha256 === packagedHash,
    false,
  );
  same(
    problems,
    "BUILD pixel path label mismatch",
    build.pixel_diff?.path_label_mismatch,
    true,
  );
  same(
    problems,
    "REBUILD pixel path label mismatch",
    rebuild.checks?.pixel_diff?.path_label_mismatch,
    true,
  );
  same(
    problems,
    "FIDELITY pixel path label mismatch",
    fidelity.reconciliation?.path_label_mismatch,
    true,
  );

  // Current service counts come from the package's own inventory. Historical
  // 17-script values remain confined to the historical block.
  const services = JSON.parse(
    files.get("evidence/service-inventory.json").toString("utf8"),
  );
  for (const key of ["sources_scanned", "scripts_scanned", "bytes_scanned"]) {
    same(
      problems,
      `BUILD service ${key}`,
      build.services?.coverage?.[key],
      services.coverage?.[key],
    );
  }
  same(
    problems,
    "BUILD service calls",
    build.services?.service_calls,
    services.absence?.service_calls ?? services.calls?.length,
  );
  same(
    problems,
    "BUILD AI calls",
    build.services?.ai_calls,
    services.absence?.ai_calls,
  );
  same(
    problems,
    "BUILD service scripts positive",
    positiveInteger(build.services?.coverage?.scripts_scanned),
    true,
  );

  // The corpus hash is a committed artifact, not a report-local number.
  const corpusHash = sha256(await readFile(corpusPath));
  same(
    problems,
    "BUILD corpus SHA-256",
    build.tests?.corpus_check?.sha256,
    corpusHash,
  );
  same(
    problems,
    "BUILD corpus result",
    build.tests?.corpus_check?.result,
    "Identisch",
  );
  same(
    problems,
    "REBUILD tests aggregate",
    rebuild.checks?.tests?.passed,
    build.tests?.passed,
  );
  same(
    problems,
    "REBUILD test files",
    rebuild.checks?.tests?.test_files,
    build.tests?.test_files,
  );
  same(
    problems,
    "REBUILD limitations count",
    rebuild.summary?.limitations,
    rebuild.limitations?.length,
  );

  const result = {
    schema: "rea.blueprint.report-provenance",
    schema_version: 1,
    package: {
      path: packagePath,
      bytes: packageBytes.length,
      sha256: packageHash,
      blueprint_id: blueprint.id,
      entries: entries.length,
      manifest_files: manifest.files?.length ?? null,
    },
    reports: {
      build: "BUILD-REPORT.json",
      rebuild: "REBUILD-REPORT.json",
      fidelity: "REBUILD-FIDELITY.json",
      historical: historical ? "REBUILD-FIDELITY.c79c.json" : null,
    },
    corpus: { path: corpusPath, sha256: corpusHash },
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

#!/usr/bin/env node
/**
 * Rebuilds a delivered real-target blueprint ZIP from its recorded source and
 * evidence and compares the bytes, package reports and external evidence
 * copies. The delivered ZIP is opened read-only; the rebuild goes to a
 * temporary directory and is removed afterwards.
 *
 *   node scripts/blueprint-artifact-check.mjs [--package <zip>]
 *     [--expected <reproducibility.json>] [--receipt <json>]
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { buildBlueprint } from "../ui/blueprint.mjs";
import {
  compareReports,
  fileSha256,
  removeDirectory,
  reportBytes,
  unpackZip,
} from "../ui/blueprint/artifact-reproducibility.mjs";
import { compareEmbeddedRepoFiles } from "../ui/blueprint/embedded-repo-files.mjs";
import { verifyPackageDir } from "../ui/blueprint/package-verify.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEFAULT_PACKAGE =
  "artifacts/blueprints/rea-tools/rea-tools-blueprint.zip";
const DEFAULT_EXPECTED = "ui/blueprint/rea-tools-reproducibility.json";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function option(args, name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (!value) throw new Error(`${name} needs a value`);
  return value;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/blueprint-artifact-check.mjs [--package <zip>] [--expected <json>] [--receipt <json>]\n",
    );
    return 0;
  }
  const packagePath = resolve(ROOT, option(args, "--package", DEFAULT_PACKAGE));
  const expectedPath = resolve(
    ROOT,
    option(args, "--expected", DEFAULT_EXPECTED),
  );
  const work = await mkdtemp(join(tmpdir(), "rea-artifact-repro-"));
  const originalRoot = join(work, "original");
  const rebuiltRoot = join(work, "rebuilt");
  const receipt = {
    schema: "rea.blueprint.artifact-reproducibility",
    schema_version: 1,
    package: packagePath,
    expected_manifest: expectedPath,
    generated_at: new Date().toISOString(),
    pass: false,
    problems: [],
    package_unchanged: null,
    integrity: null,
    embedded_repo_files: null,
    inputs: [],
    reports: null,
    rebuilt: null,
  };

  try {
    if (!existsSync(packagePath)) {
      receipt.problems.push(`Fehlt: ${packagePath}`);
      return receipt;
    }
    if (!existsSync(expectedPath)) {
      receipt.problems.push(`Fehlt: ${expectedPath}`);
      return receipt;
    }
    const expected = JSON.parse(await readFile(expectedPath, "utf8"));
    const originalBytes = await readFile(packagePath);
    const originalHash = sha256(originalBytes);
    receipt.expected = expected.package ?? null;
    receipt.observed = { bytes: originalBytes.length, sha256: originalHash };
    if (expected.package?.sha256 && expected.package.sha256 !== originalHash)
      receipt.problems.push(
        `Ausgeliefertes ZIP hat SHA-256 ${originalHash}, erwartet ${expected.package.sha256}.`,
      );
    if (
      expected.package?.bytes &&
      expected.package.bytes !== originalBytes.length
    )
      receipt.problems.push(
        `Ausgeliefertes ZIP hat ${originalBytes.length} Bytes, erwartet ${expected.package.bytes}.`,
      );

    const originalReports = await unpackZip(originalBytes, originalRoot);
    const integrity = await verifyPackageDir(originalRoot);
    receipt.integrity = {
      ok: integrity.ok === true,
      files: integrity.files?.length ?? null,
      references: {
        total: integrity.references?.total ?? null,
        resolved: integrity.references?.resolved ?? null,
        unresolved: integrity.references?.unresolved?.length ?? null,
      },
      claims: {
        total: integrity.claims?.total ?? null,
        hashed: integrity.claims?.hashed ?? null,
        missing: integrity.claims?.missing ?? null,
        mismatched: integrity.claims?.mismatched ?? null,
      },
      violations: (integrity.violations ?? []).slice(0, 20),
    };
    if (!integrity.ok) receipt.problems.push("Paketintegrität ist nicht grün.");

    // Whole-archive digests cannot say which copied source is stale. This check
    // reads the delivered ZIP only and compares every directly embedded repo
    // file with the working tree, byte for byte.
    const embedded = await compareEmbeddedRepoFiles({
      archive: originalBytes,
      root: ROOT,
      kind: "rea",
    });
    receipt.embedded_repo_files = {
      pass: embedded.pass,
      compared: embedded.compared,
      changed: embedded.changed.slice(0, 20),
      missing: embedded.missing.slice(0, 20),
      unmapped: embedded.unmapped.slice(0, 20),
      problems: embedded.problems.slice(0, 20),
    };
    if (!embedded.pass)
      receipt.problems.push(
        `${embedded.problems.length} eingebettete Repo-Datei(en) stimmen nicht mit dem Arbeitsbaum überein.`,
      );

    const packagedManifest = JSON.parse(
      await readFile(join(originalRoot, "MANIFEST.json"), "utf8"),
    );
    const packagedBlueprint = JSON.parse(
      await readFile(join(originalRoot, "blueprint.json"), "utf8"),
    );
    if (packagedManifest.produced_at !== expected.build?.generated_at)
      receipt.problems.push(
        `MANIFEST.produced_at ${packagedManifest.produced_at} stimmt nicht mit ${expected.build?.generated_at} überein.`,
      );
    if (packagedBlueprint.target?.url !== expected.build?.target)
      receipt.problems.push(
        `blueprint.target.url ${packagedBlueprint.target?.url} stimmt nicht mit ${expected.build?.target} überein.`,
      );

    const external = new Map(
      (expected.external_inputs ?? []).map((item) => [
        item.package_path,
        item.path,
      ]),
    );
    for (const [packagePathName, externalPath] of external) {
      const absoluteExternal = resolve(ROOT, externalPath);
      const absolutePackage = join(originalRoot, packagePathName);
      const row = {
        path: externalPath,
        package_path: packagePathName,
        expected_sha256: await fileSha256(absoluteExternal).catch(() => null),
        package_sha256: await fileSha256(absolutePackage).catch(() => null),
      };
      if (row.expected_sha256 !== row.package_sha256) {
        const [externalBytes, packageBytes] = await Promise.all([
          readFile(absoluteExternal).catch(() => null),
          readFile(absolutePackage).catch(() => null),
        ]);
        if (
          externalBytes &&
          packageBytes &&
          packagePathName.endsWith(".json")
        ) {
          try {
            row.semantic_equal = isDeepStrictEqual(
              JSON.parse(externalBytes.toString("utf8")),
              JSON.parse(packageBytes.toString("utf8")),
            );
          } catch {
            row.semantic_equal = false;
          }
        }
      }
      row.pass =
        row.expected_sha256 !== null &&
        (row.expected_sha256 === row.package_sha256 ||
          row.semantic_equal === true);
      receipt.inputs.push(row);
      if (!row.pass)
        receipt.problems.push(
          `Externe Evidence ${externalPath} stimmt nicht mit ${packagePathName} überein.`,
        );
    }

    const packageFile = (path) => {
      const absolute = join(originalRoot, path);
      if (!existsSync(absolute)) throw new Error(`Paketdatei fehlt: ${path}`);
      return absolute;
    };
    const externalFile = (packagePathName) => {
      const path = external.get(packagePathName);
      return path ? resolve(ROOT, path) : packageFile(packagePathName);
    };
    const source = packageFile("source/web/project");
    const result = await buildBlueprint({
      kind: "web",
      target: expected.build?.target,
      input: {
        web: {
          capture: externalFile("evidence/web-capture.json"),
          analysis: packageFile("evidence/web-analysis.json"),
          source,
          site: packageFile("source/web/project/_site"),
          siteFetch: packageFile("evidence/site-fetch.json"),
          routeSweep: externalFile("evidence/route-sweep.json"),
          scripts: packageFile("source/web/project/_site/assets"),
          workerNegotiation: externalFile("evidence/worker-negotiation.json"),
          pixelDiff: externalFile("evidence/pixel-diff.json"),
          rebuildScreenshot: packageFile("surface/rebuild-screenshot.png"),
          scenario: externalFile("capture/scenario.json"),
        },
      },
      includeSources: true,
      artifactsDir: rebuiltRoot,
      reaVersion: expected.build?.rea_version,
      generatedAt: expected.build?.generated_at,
      allowIncomplete: false,
      onProgress: () => {},
    });
    const rebuiltBytes = await readFile(result.zipPath);
    const rebuiltHash = sha256(rebuiltBytes);
    receipt.rebuilt = {
      bytes: rebuiltBytes.length,
      sha256: rebuiltHash,
      blueprint_id: result.blueprintId,
      analysis_id: result.analysisId,
      files: result.manifest?.files?.length ?? null,
    };
    if (rebuiltHash !== originalHash)
      receipt.problems.push(
        `Rebuild hat SHA-256 ${rebuiltHash}, ausgeliefert ist ${originalHash}.`,
      );

    const rebuiltReports = await reportBytes(result.dir);
    receipt.reports = compareReports(originalReports, rebuiltReports);
    if (receipt.reports.missing.length > 0)
      receipt.problems.push(
        `${receipt.reports.missing.length} Bericht(e) fehlen im Rebuild.`,
      );
    if (receipt.reports.changed.length > 0)
      receipt.problems.push(
        `${receipt.reports.changed.length} Bericht(e) weichen vom Rebuild ab.`,
      );

    const afterHash = sha256(await readFile(packagePath));
    receipt.package_unchanged = afterHash === originalHash;
    if (!receipt.package_unchanged)
      receipt.problems.push(
        "Das ausgelieferte ZIP wurde während der Prüfung verändert.",
      );

    receipt.pass = receipt.problems.length === 0;
    return receipt;
  } catch (error) {
    receipt.problems.push(error?.message ?? String(error));
    return receipt;
  } finally {
    await removeDirectory(work);
  }
}

const receipt = await main();
if (receipt && typeof receipt === "object" && "pass" in receipt) {
  const receiptPath = option(process.argv.slice(2), "--receipt");
  if (receiptPath) {
    const absolute = resolve(ROOT, receiptPath);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        package: receipt.package,
        expected_sha256: receipt.expected?.sha256 ?? null,
        observed_sha256: receipt.observed?.sha256 ?? null,
        rebuilt_sha256: receipt.rebuilt?.sha256 ?? null,
        reports: receipt.reports,
        embedded_repo_files: receipt.embedded_repo_files,
        package_unchanged: receipt.package_unchanged,
        pass: receipt.pass,
        problems: receipt.problems,
      },
      null,
      2,
    )}\n`,
  );
  process.exitCode = receipt.pass ? 0 : 1;
} else {
  process.exitCode = 0;
}

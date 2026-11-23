#!/usr/bin/env node
/**
 * Reproducible build of the shipped corpus package (spec §10).
 *
 * The archive is the deliverable, so the build must not read the clock:
 * `PRODUCED_AT` is pinned and travels into `MANIFEST.json` and into every ZIP
 * timestamp, which is what makes two runs over the same tree byte-identical.
 * The build reads only `ui/blueprint*` and `node:` modules, so it runs in a
 * fresh clone without `node_modules` and without network access.
 *
 *   node scripts/blueprint-build.mjs            # writes dist/blueprint-1.0.0-corpus.zip
 *   node scripts/blueprint-build.mjs --check    # rebuilds and compares the committed archive
 *   node scripts/blueprint-build.mjs --check --archive FILE  # compares another copy
 *   node scripts/blueprint-build.mjs --out DIR  # writes the archive somewhere else
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildBlueprint } from "../ui/blueprint.mjs";
import {
  FIDELITY_REPORT,
  fidelityAudit,
} from "../ui/blueprint/corpus/fidelity-audit.mjs";
import { compareEmbeddedRepoFiles } from "../ui/blueprint/embedded-repo-files.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Pinned `produced_at`; part of the archive bytes, so it is part of its identity. */
const PRODUCED_AT = "2026-11-21T00:30:00.000Z";
const ARCHIVE_NAME = "blueprint-1.0.0-corpus.zip";
const CAPTURE = join(
  ROOT,
  "ui/blueprint/corpus/web-fixture/blueprint/capture.json",
);

function flag(name) {
  return process.argv.includes(name);
}

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value ? resolve(ROOT, value) : fallback;
}

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
const run = promisify(execFile);

if (!existsSync(join(ROOT, FIDELITY_REPORT))) {
  process.stderr.write(
    `Fehlt: ${FIDELITY_REPORT}\nDer Paketbau braucht den beigelegten Fidelity-Bericht; ohne ihn wäre der Audit-Claim unbelegt.\n`,
  );
  process.exit(1);
}

const work = await mkdtemp(join(tmpdir(), "rea-blueprint-build-"));
try {
  const result = await buildBlueprint({
    kind: "web",
    target: "https://shop.test/",
    input: { web: { capture: CAPTURE } },
    artifactsDir: work,
    includeSources: false,
    reaVersion: "build",
    generatedAt: PRODUCED_AT,
    audit: await fidelityAudit(ROOT),
    onProgress: () => {},
  });

  // The report is only worth shipping if the archive reproduces it: run the
  // packaged reproducer against the just-built directory before writing dist.
  try {
    await run(
      process.execPath,
      [join(result.dir, "audit", "scripts", "reproduce-fidelity.mjs"), "."],
      { cwd: result.dir },
    );
  } catch (error) {
    // Throwing keeps the outer `finally` cleanup: the archive must not be
    // written when its own reproduction fails.
    throw new Error(
      `Fidelity-Bericht nicht reproduzierbar:\n${error.stderr || error.message}`,
    );
  }

  const built = await readFile(result.zipPath);
  const digest = sha256(built);

  // Compare every directly embedded repository file before the archive is
  // accepted or written. The check reads the ZIP only; stale sources fail with
  // their package and working-tree paths instead of a single archive digest.
  let archiveToCheck = built;
  let committedPath = null;
  if (flag("--check")) {
    committedPath = option("--archive", join(ROOT, "dist", ARCHIVE_NAME));
    try {
      archiveToCheck = await readFile(committedPath);
    } catch {
      process.stderr.write(`Fehlt: ${committedPath}\n`);
      process.exit(1);
    }
  }
  const embedded = await compareEmbeddedRepoFiles({
    archive: archiveToCheck,
    root: ROOT,
    kind: "corpus",
  });
  process.stdout.write(
    `Eingebettete Repo-Dateien: ${embedded.compared} geprüft, ${embedded.problems.length} Abweichung(en).\n`,
  );
  if (!embedded.pass) {
    for (const problem of embedded.problems)
      process.stderr.write(`${problem}\n`);
    process.stderr.write("Abweichung: eingebettete Repo-Dateien sind stale.\n");
    process.exit(1);
  }

  if (flag("--check")) {
    const expected = sha256(archiveToCheck);
    process.stdout.write(`Reproduziert: ${digest}\n`);
    process.stdout.write(`Eingecheckt:  ${expected}\n`);
    if (digest !== expected) {
      process.stderr.write(
        "Abweichung: der Build reproduziert das eingecheckte Archiv nicht.\n",
      );
      process.exit(1);
    }
    process.stdout.write("Identisch.\n");
  } else {
    const outDir = option("--out", join(ROOT, "dist"));
    await mkdir(outDir, { recursive: true });
    const target = join(outDir, ARCHIVE_NAME);
    await copyFile(result.zipPath, target);
    process.stdout.write(`Archiv: ${target}\n`);
    process.stdout.write(`sha256: ${digest}\n`);
  }
} finally {
  await rm(work, { recursive: true, force: true }).catch(() => {});
}

#!/usr/bin/env node
/**
 * Reproducible build of the real-target blueprint.
 *
 * The capture, analysis and source tree are the recorded target inputs; the
 * Worker probe, route sweep and pixel diff are recorded verification inputs.
 * `--generated-at` pins every timestamp in the ZIP, so two runs over the same
 * inputs produce byte-identical archives.
 *
 *   node scripts/blueprint-build-target.mjs \
 *     --target https://rea.tools/ \
 *     --capture /tmp/rea-old/evidence/web-capture.json \
 *     --analysis /tmp/rea-old/evidence/web-analysis.json \
 *     --source-root /tmp/rea-old/source/web/project \
 *     --site-fetch /tmp/rea-old/evidence/site-fetch.json \
 *     --route-sweep artifacts/captures/rea-tools/route-sweep.json \
 *     --out artifacts/blueprints/rea-tools
 */

import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { buildBlueprint } from "../ui/blueprint.mjs";

const DEFAULTS = Object.freeze({
  out: "artifacts/blueprints/rea-tools",
  generatedAt: "2026-11-22T19:00:00.000Z",
  routeSweep: "artifacts/captures/rea-tools/route-sweep.json",
  workerNegotiation: "artifacts/captures/rea-tools/worker-negotiation.json",
  pixelDiff: "artifacts/captures/rea-tools/pixel-diff.json",
  rebuildScreenshot: "artifacts/captures/rea-tools/rebuild-screenshot.png",
  scenario: "artifacts/blueprints/rea-tools/capture-scenario.json",
});

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      throw new Error(`unexpected argument ${JSON.stringify(token)}`);
    }
    const [name, inline] = token.slice(2).split("=", 2);
    if (name === "allow-incomplete") {
      args[name] = true;
      if (inline !== undefined) args[name] = inline === "true";
      continue;
    }
    const value = inline ?? argv[index + 1];
    if (value === undefined) throw new Error(`missing value for --${name}`);
    args[name] = value;
    if (inline === undefined) index += 1;
  }
  return args;
}

function required(args, name) {
  const value = args[name];
  if (!value) throw new Error(`--${name} is required`);
  return resolve(value);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const target = args.target ?? "https://rea.tools/";
  const capture = required(args, "capture");
  const analysis = required(args, "analysis");
  const sourceRoot = required(args, "source-root");
  const siteFetch = required(args, "site-fetch");
  const routeSweep = resolve(args["route-sweep"] ?? DEFAULTS.routeSweep);
  const workerNegotiation = resolve(
    args["worker-negotiation"] ?? DEFAULTS.workerNegotiation,
  );
  const pixelDiff = resolve(args["pixel-diff"] ?? DEFAULTS.pixelDiff);
  const rebuildScreenshot = resolve(
    args["rebuild-screenshot"] ?? DEFAULTS.rebuildScreenshot,
  );
  const scenario = resolve(args.scenario ?? DEFAULTS.scenario);
  const out = resolve(args.out ?? DEFAULTS.out);
  const generatedAt = args["generated-at"] ?? DEFAULTS.generatedAt;
  const scripts = resolve(args.scripts ?? join(sourceRoot, "_site", "assets"));
  if (!existsSync(scripts)) {
    throw new Error(`--scripts ${scripts} does not exist`);
  }

  const work = await mkdtemp(join(tmpdir(), "rea-target-build-"));
  try {
    const result = await buildBlueprint({
      kind: "web",
      target,
      input: {
        web: {
          capture,
          analysis,
          source: sourceRoot,
          site: join(sourceRoot, "_site"),
          siteFetch,
          routeSweep,
          scripts,
          workerNegotiation,
          pixelDiff,
          rebuildScreenshot,
          scenario,
        },
      },
      includeSources: true,
      artifactsDir: work,
      reaVersion: "6.10.1",
      generatedAt,
      allowIncomplete: args["allow-incomplete"] === true,
      onProgress: (step) => {
        if (args.verbose) {
          process.stderr.write(
            `${step.phase ?? "build"} ${step.message ?? ""}\n`,
          );
        }
      },
    });
    await mkdir(out, { recursive: true });
    const targetZip = join(out, "rea-tools-blueprint.zip");
    await copyFile(result.zipPath, targetZip);
    const bytes = await readFile(targetZip);
    process.stdout.write(
      `${JSON.stringify(
        {
          zip: targetZip,
          bytes: bytes.length,
          sha256: sha256(bytes),
          blueprint_id: result.blueprintId,
          analysis_id: result.analysisId,
          gate: result.gate,
          closure: result.blueprint?.closure ?? null,
          violations: result.violations.length,
          claims: result.blueprint?.claims?.length ?? null,
          files: result.manifest?.files?.length ?? null,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((error) => {
  process.stderr.write(`blueprint-build-target: ${error?.message ?? error}\n`);
  process.exitCode = 1;
});

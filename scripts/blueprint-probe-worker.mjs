#!/usr/bin/env node
/**
 * Records the live Worker negotiation probe as package evidence.
 *
 *   node scripts/blueprint-probe-worker.mjs \
 *     --origin https://rea.tools/ \
 *     --out artifacts/captures/rea-tools/worker-negotiation.json
 *
 * The output is consumed by `buildBlueprint({ input: { web: { workerNegotiation
 * } } })`; the build itself never calls the network, so two builds over the same
 * record are byte-identical.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { probeWorkerNegotiation } from "../ui/blueprint/probes/worker-negotiation.mjs";

const USAGE = `Usage: node scripts/blueprint-probe-worker.mjs --origin <url> --out <file> [--timeout <ms>] [--fallback <path>]`;

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value === undefined ? fallback : value;
}

const origin = option("--origin");
if (!origin || process.argv.includes("--help") || process.argv.includes("-h")) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(origin ? 0 : 2);
}

const out = resolve(
  option("--out", "artifacts/captures/rea-tools/worker-negotiation.json"),
);
const timeoutMs = Number(option("--timeout", "10000"));
const fallbackPath = option("--fallback", "/index.html");

const result = await probeWorkerNegotiation({
  origin,
  timeoutMs,
  fallbackPath,
});
await mkdir(dirname(out), { recursive: true });
await writeFile(out, `${JSON.stringify(result, null, 2)}\n`, "utf8");
process.stdout.write(
  `Worker-Probe: ${result.complete ? "complete" : "partial"} · ${result.checks.filter((check) => check.ok).length}/${result.checks.length} checks · ${out}\n`,
);
if (!result.complete) {
  process.stderr.write(`Fehlend: ${result.missing.join(", ")}\n`);
}
process.exit(result.complete ? 0 : 1);

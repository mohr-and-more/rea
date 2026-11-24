#!/usr/bin/env node
/**
 * One-command verifier for a proof-carrying rebuild submission.
 *
 *   node audit/scripts/verify-submission.mjs <package> <rebuild> <agent-report.json> [options]
 *
 * It checks the package, runs the rebuild acceptance harness, recomputes every
 * evidence digest, validates every claim and its criteria, and checks the route
 * sweep against the package's complete route inventory. Exit 0 means every
 * check passed; exit 1 means the receipt records a failure.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { verifySubmission } from "../ui/blueprint/submission.mjs";

const USAGE = `Usage:
  node audit/scripts/verify-submission.mjs <package> <rebuild> <agent-report.json> [options]

Checks:
  - package manifest, references and gate
  - rebuild acceptance harness (all criteria must pass)
  - agent-report package id and manifest SHA-256
  - every evidence path and SHA-256 in package / rebuild / submission
  - every claim evidence id; named acceptance criteria must have passed
  - every declared assumption and its evidence
  - full route sweep when the package contains surface/site-routes.json

Options:
  --route-sweep <json>   use this sweep instead of the report's path
  --dom <html>           use this rendered DOM instead of <rebuild>/index.html
  --out <json>           receipt path (default: next to the report)
  --quiet                only print the final verdict and receipt path
  -h, --help             show this help

Exit: 0 pass, 1 fail, 2 invalid invocation.`;

function parseArgs(argv) {
  const positional = [];
  const options = {
    routeSweepPath: null,
    domPath: null,
    outPath: null,
    quiet: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--quiet") {
      options.quiet = true;
    } else if (arg === "--route-sweep" || arg === "--dom" || arg === "--out") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${arg} braucht einen Pfad.`);
      }
      index += 1;
      if (arg === "--route-sweep") options.routeSweepPath = value;
      if (arg === "--dom") options.domPath = value;
      if (arg === "--out") options.outPath = value;
    } else if (arg.startsWith("--")) {
      throw new Error(`Unbekannte Option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (options.help) return options;
  if (positional.length !== 3) {
    throw new Error("Erwartet: <package> <rebuild> <agent-report.json>.");
  }
  return {
    ...options,
    packageRoot: resolve(positional[0]),
    rebuildRoot: resolve(positional[1]),
    reportPath: resolve(positional[2]),
  };
}

function inside(parent, child) {
  const root = resolve(parent);
  const full = resolve(child);
  return full === root || full.startsWith(`${root}${sep}`);
}

function printFailures(receipt) {
  for (const failure of receipt.failures) {
    const subject = failure.subject ? ` [${failure.subject}]` : "";
    console.error(`FAIL ${failure.code}${subject}: ${failure.detail}`);
  }
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`verify-submission: ${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const outPath = resolve(
    options.outPath ?? `${dirname(options.reportPath)}/submission-receipt.json`,
  );
  if (
    inside(options.packageRoot, outPath) ||
    inside(options.rebuildRoot, outPath)
  ) {
    console.error(
      `verify-submission: Das Receipt darf nicht im Paket oder Rebuild liegen: ${outPath}\n\n${USAGE}`,
    );
    process.exitCode = 2;
    return;
  }

  let receipt;
  try {
    receipt = await verifySubmission({
      packageRoot: options.packageRoot,
      rebuildRoot: options.rebuildRoot,
      reportPath: options.reportPath,
      routeSweepPath: options.routeSweepPath,
      domPath: options.domPath,
    });
  } catch (error) {
    console.error(`verify-submission: ${error.message}`);
    process.exitCode = 2;
    return;
  }

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");

  const rebuild = receipt.rebuild?.summary;
  const rebuildTotal = rebuild
    ? rebuild.passed + rebuild.failed + rebuild.skipped + rebuild.unexecutable
    : null;
  const report = receipt.agent_report;
  const routes = receipt.route_sweep;
  console.log(
    `Submission: ${receipt.verdict.toUpperCase()} · ` +
      `${report.claims} Claims, ${report.assumptions} Annahmen, ` +
      `${report.evidence_checked}/${report.evidence} Evidenzen · ` +
      `Rebuild ${rebuild ? `${rebuild.passed}/${rebuildTotal}` : "nicht ausgeführt"} · ` +
      `Routen ${routes.applicable ? `${routes.ok_count}/${routes.total}` : "n/a"}`,
  );
  console.log(`Receipt: ${outPath}`);
  if (receipt.verdict !== "pass") printFailures(receipt);
  process.exitCode = receipt.verdict === "pass" ? 0 : 1;
}

await main();

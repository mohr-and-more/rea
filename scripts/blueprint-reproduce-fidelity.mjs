#!/usr/bin/env node
/**
 * Reproduces the packaged fidelity report from the archive itself (spec §10).
 *
 * The archive ships the rebuild the report was produced against and this CLI,
 * so a reader can re-run the acceptance subset without the repository, the
 * original target or network access. The scope declaration is a separate
 * packaged file: the reproducer compares it with the report and both READMEs
 * before it runs anything, so a drifted boundary fails closed instead of being
 * copied into the new report.
 */

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { normaliseScope, runFidelity } from "../ui/blueprint/fidelity.mjs";
import { FIDELITY_SCOPE_FILE, scopeLines } from "../ui/blueprint/scope.mjs";

const USAGE = `Usage: node audit/scripts/reproduce-fidelity.mjs <paketverzeichnis>

Führt den Fidelity-Lauf gegen den mitgelieferten Rebuild unter audit/rebuild/
aus und vergleicht den Bericht byte-gleich mit audit/fidelity-report.json.`;

const target = process.argv[2];
if (!target || target === "--help" || target === "-h") {
  process.stdout.write(`${USAGE}\n`);
  process.exit(target ? 0 : 2);
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const root = resolve(target);
let expectedText;
let expected;
let scope;
try {
  expectedText = await readFile(
    join(root, "audit", "fidelity-report.json"),
    "utf8",
  );
  expected = JSON.parse(expectedText);
  scope = normaliseScope(
    JSON.parse(await readFile(join(root, FIDELITY_SCOPE_FILE), "utf8")),
  );
} catch (error) {
  fail(
    `Fidelity: Bericht oder Scope-Erklärung fehlt oder ist ungültig (${error.message}).`,
  );
}

// The report embeds the scope, but it is not the source of truth: the separate
// declaration is. A report that names a different boundary must not be
// reproduced with its own copy.
if (!isDeepStrictEqual(expected.scope, scope)) {
  fail(
    `Fidelity: die Scope-Erklärung in ${FIDELITY_SCOPE_FILE} weicht vom gepackten Bericht ab.`,
  );
}
const declaration = scopeLines(scope);
for (const name of ["README.txt", "audit/README.md"]) {
  let text = "";
  try {
    text = await readFile(join(root, name), "utf8");
  } catch {
    text = "";
  }
  const missing = declaration.filter((line) => !text.includes(line));
  if (missing.length > 0) {
    fail(
      `Fidelity: die Scope-Erklärung in ${name} weicht ab:\n${missing.join("\n")}`,
    );
  }
}

const report = await runFidelity({
  package: root,
  rebuild: join(root, "audit", "rebuild"),
  scope,
});
const actual = `${JSON.stringify(report, null, 2)}\n`;
if (actual !== expectedText) {
  const failed = report.criteria.filter(
    (criterion) => criterion.status === "failed",
  );
  if (failed.length > 0) {
    process.stderr.write(
      `Fidelity: der reproduzierte Bericht weicht vom gepackten Bericht ab; fehlgeschlagene Kriterien:\n${failed
        .map((criterion) => `- ${criterion.id}: ${criterion.detail ?? ""}`)
        .join("\n")}\n`,
    );
  } else {
    process.stderr.write(
      "Fidelity: der reproduzierte Bericht weicht vom gepackten Bericht ab.\n",
    );
  }
  process.exit(1);
}
process.stdout.write(
  `Fidelity: Bericht reproduziert (${report.verdict}, ${report.summary.passed} bestanden, ${report.summary.failed} fehlgeschlagen).\n`,
);

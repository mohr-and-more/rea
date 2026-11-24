/**
 * The verifier that travels with the package (spec §10).
 *
 * The archive has to answer "is this package still valid?" without the
 * repository: `node audit/scripts/blueprint-verify.mjs .` must work from the
 * unpacked download with nothing but Node. This module collects the verifier's
 * own import closure and the CLI that runs it.
 *
 * Every file is copied byte for byte under `audit/` with its repository-relative
 * path, so the relative imports inside the closure resolve inside the package
 * and no import has to be rewritten. There is no second implementation: the
 * packaged checker is the same file the repository tests, and the build refuses
 * to continue when a relative import cannot be read.
 */

import { readFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ENTRIES = [
  {
    entry: fileURLToPath(new URL("./package-verify.mjs", import.meta.url)),
    cli: resolve(PROJECT, "scripts/blueprint-verify.mjs"),
    name: "audit/scripts/blueprint-verify.mjs",
  },
  {
    entry: fileURLToPath(new URL("./fidelity.mjs", import.meta.url)),
    cli: resolve(PROJECT, "scripts/rebuild-verify.mjs"),
    name: "audit/scripts/verify-rebuild.mjs",
  },
  {
    entry: resolve(PROJECT, "scripts/snapshot-home.mjs"),
    cli: resolve(PROJECT, "scripts/snapshot-home.mjs"),
    name: "audit/scripts/snapshot-home.mjs",
  },
  {
    entry: resolve(PROJECT, "scripts/sweep-routes.mjs"),
    cli: resolve(PROJECT, "scripts/sweep-routes.mjs"),
    name: "audit/scripts/sweep-routes.mjs",
  },
  {
    entry: resolve(PROJECT, "scripts/replay-verify.mjs"),
    cli: resolve(PROJECT, "scripts/replay-verify.mjs"),
    name: "audit/scripts/replay-verify.mjs",
  },
  {
    entry: resolve(PROJECT, "scripts/acceptance-loop.mjs"),
    cli: resolve(PROJECT, "scripts/acceptance-loop.mjs"),
    name: "audit/scripts/acceptance-loop.mjs",
  },
  {
    entry: fileURLToPath(new URL("./submission.mjs", import.meta.url)),
    cli: resolve(PROJECT, "scripts/verify-submission.mjs"),
    name: "audit/scripts/verify-submission.mjs",
  },
];
// The fidelity reproducer only makes sense with its packaged report and rebuild.
const FIDELITY = {
  entry: fileURLToPath(new URL("./fidelity.mjs", import.meta.url)),
  cli: resolve(PROJECT, "scripts/blueprint-reproduce-fidelity.mjs"),
  name: "audit/scripts/reproduce-fidelity.mjs",
};

/** `import … from "./x.mjs"` and `import "./x.mjs"`, across line breaks. */
const IMPORT = /^[ \t]*import\s+(?:[^"']*?\s+from\s+)?["'](\.[^"']+)["']/gm;

/** Every relative module the verifier reaches, resolved and sorted. */
async function closure(entries) {
  const seen = new Set();
  const visit = async (file) => {
    const path = resolve(file);
    if (seen.has(path)) return;
    seen.add(path);
    const text = await readFile(path, "utf8");
    for (const match of text.matchAll(IMPORT)) {
      await visit(resolve(dirname(path), match[1]));
    }
  };
  for (const entry of entries) await visit(entry);
  return [...seen].sort();
}

/**
 * Package parts of the standalone checker, keyed by their packaged path.
 * `audit/ui/blueprint/…` mirrors the repository so the copied imports keep
 * pointing at the copied modules, and `audit/scripts/blueprint-verify.mjs`
 * reaches them through `../ui/blueprint/…` exactly as it does in the repo.
 */
export async function auditParts({ fidelity = false } = {}) {
  const parts = new Map();
  for (const { entry, cli, name: cliName } of fidelity
    ? [...ENTRIES, FIDELITY]
    : ENTRIES) {
    // The CLI is copied verbatim, so its relative imports must be in the
    // closure too; otherwise a packaged checker can import a missing module.
    // The CLI itself is added below under its short archive name, not twice.
    for (const file of await closure([entry, cli])) {
      if (resolve(file) === resolve(cli)) continue;
      const name = relative(PROJECT, file).split(sep).join("/");
      parts.set(`audit/${name}`, await readFile(file, "utf8"));
    }
    parts.set(cliName, await readFile(cli, "utf8"));
  }
  return new Map(
    [...parts].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  );
}

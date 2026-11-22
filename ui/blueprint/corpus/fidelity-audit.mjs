/**
 * The audit claim that carries the fidelity run into the shipped package.
 *
 * Build and tests read the same statement, falsifier and report path, so the
 * archive and the checks that hold it cannot drift. The report is committed, so
 * a build without it fails closed instead of shipping an unbacked claim. Rebuild
 * and reproducer travel with the archive; the claim names that boundary.
 */
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { normaliseScope } from "../fidelity.mjs";
import { FIDELITY_SCOPE_FILE } from "../scope.mjs";

/** Repository-relative path of the committed report. */
export const FIDELITY_REPORT =
  "ui/blueprint/corpus/web-fixture/fidelity/rebuild-report.json";

/** What the run proves, passed to the harness and printed by the package. */
export const FIDELITY_SCOPE =
  "ui/blueprint/corpus/web-fixture/fidelity/scope.json";

/** The rebuild the report was produced against; it ships under `audit/`. */
export const FIDELITY_REBUILD = "ui/blueprint/corpus/web-fixture/rebuild";

export const FIDELITY_AUDIT = {
  id: "web.fidelity.rebuild",
  path: "audit/fidelity-report.json",
  statement:
    "Ein allein aus den Dokumenten dieses Pakets abgeleiteter, mitgelieferter Rebuild besteht den Fidelity-Lauf; audit/scripts/reproduce-fidelity.mjs reproduziert den Bericht aus dem Archiv. Das Originalartefakt war nicht zugänglich; belegt sind Ableitbarkeit und interne Konsistenz, nicht Gleichheit mit dem Original.",
  falsifier:
    "acceptance.criterion.die-startseite-rendert-mit-denselben-landmarks-b",
  limits: [
    "Der Falsifier benennt die DOM-Prüfung der Startseite; die übrigen Kriterien belegt der reproduzierte Bericht.",
    "Der Bericht nennt in `scope`, woraus der Rebuild abgeleitet wurde und was der Lauf nicht belegt; `audit/fidelity-scope.json` ist die separat gepackte und geprüfte Erklärung.",
    "Rebuild und Reproduktionsskript reisen mit dem Archiv; der Lauf prüft die dokumentierten Kriterien gegen diesen Rebuild, nicht das Originalartefakt.",
  ],
  reproduce: true,
};

/** Every rebuild file, sorted and prefixed for the package. */
async function rebuildFiles(root) {
  const files = [];
  const walk = async (directory, prefix) => {
    const entries = await readdir(join(root, directory), {
      withFileTypes: true,
    });
    entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    for (const entry of entries) {
      const path = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(`${directory}/${entry.name}`, path);
        continue;
      }
      files.push({
        path,
        contents: await readFile(join(root, directory, entry.name)),
      });
    }
  };
  await walk(FIDELITY_REBUILD, "audit/rebuild");
  return files;
}

/** The `audit` input for `buildBlueprint`, read from `root`. */
export async function fidelityAudit(root) {
  const contents = await readFile(join(root, FIDELITY_REPORT), "utf8");
  const report = JSON.parse(contents);
  const scope = normaliseScope(
    JSON.parse(await readFile(join(root, FIDELITY_SCOPE), "utf8")),
  );
  // The report embeds a copy of the scope. Packing the two without comparing
  // them would let a report describe a different run than the declaration it
  // ships with, so the build refuses the combination.
  if (!isDeepStrictEqual(report.scope, scope)) {
    throw new Error(
      `${FIDELITY_REPORT} scope does not match ${FIDELITY_SCOPE}`,
    );
  }
  return [
    {
      ...FIDELITY_AUDIT,
      contents,
      scope,
      files: [
        ...(await rebuildFiles(root)),
        {
          path: FIDELITY_SCOPE_FILE,
          contents: `${JSON.stringify(scope, null, 2)}\n`,
        },
      ],
    },
  ];
}

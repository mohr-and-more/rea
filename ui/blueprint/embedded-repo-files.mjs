/**
 * Read-only comparison of repository files embedded in a blueprint archive.
 *
 * Whole-archive digests answer "did anything change", but not which embedded
 * source is stale. This module maps every directly embedded repository file —
 * the audit closure, the packaged mutator, schemas and the corpus rebuild — to
 * its working-tree path and compares the bytes one file at a time. Derived
 * package documents and transformed evidence are deliberately not mapped: they
 * are produced by the build, not copied from the tree.
 *
 * The archive is only read. Nothing here unpacks it, rewrites it or reseals a
 * manifest, so it is safe to run from an existing check.
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { readZipEntries } from "./fidelity.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Repository path for a directly embedded package file, or null. */
function repositoryPath(packagePath, kind) {
  const path = posix.normalize(String(packagePath || "")).replaceAll("\\", "/");
  if (path.startsWith("/")) return null;
  if (path === "audit/mutate.mjs") return "ui/blueprint/proofs.mjs";
  if (path === "audit/scripts/verify-rebuild.mjs")
    return "scripts/rebuild-verify.mjs";
  if (path === "audit/scripts/reproduce-fidelity.mjs")
    return "scripts/blueprint-reproduce-fidelity.mjs";
  if (/^audit\/(?:scripts|ui)\//.test(path)) return path.slice("audit/".length);
  if (/^schemas\/[^/]+\.schema\.json$/.test(path))
    return `ui/blueprint/schemas/${path.slice("schemas/".length)}`;
  if (kind === "corpus") {
    if (path === "audit/fidelity-report.json")
      return "ui/blueprint/corpus/web-fixture/fidelity/rebuild-report.json";
    if (path.startsWith("audit/rebuild/"))
      return `ui/blueprint/corpus/web-fixture/${path.slice("audit/".length)}`;
  }
  return null;
}

/** Files this contract claims to compare; an unmapped candidate is a defect. */
function isCandidate(path, kind) {
  return (
    path === "audit/mutate.mjs" ||
    /^audit\/(?:scripts|ui)\/.+\.mjs$/.test(path) ||
    /^schemas\/[^/]+\.schema\.json$/.test(path) ||
    (kind === "corpus" &&
      (path === "audit/fidelity-report.json" ||
        path.startsWith("audit/rebuild/")))
  );
}

/**
 * Compares an archive's directly embedded repository files with `root`.
 * Returns `{ pass, compared, changed, missing, unmapped }`; every entry names
 * both paths and both SHA-256 values so a stale source is actionable.
 */
export async function compareEmbeddedRepoFiles({ archive, root, kind } = {}) {
  if (!Buffer.isBuffer(archive)) {
    return {
      pass: false,
      compared: 0,
      changed: [],
      missing: [],
      unmapped: [],
      problems: ["archive must be a Buffer"],
    };
  }
  if (!root || (kind !== "rea" && kind !== "corpus")) {
    return {
      pass: false,
      compared: 0,
      changed: [],
      missing: [],
      unmapped: [],
      problems: ["root and kind (rea or corpus) are required"],
    };
  }
  const changed = [];
  const missing = [];
  const unmapped = [];
  let compared = 0;
  let entries;
  try {
    entries = readZipEntries(archive);
  } catch (error) {
    return {
      pass: false,
      compared: 0,
      changed: [],
      missing: [],
      unmapped: [],
      problems: [`Archiv ist nicht lesbar: ${error?.message ?? String(error)}`],
    };
  }
  for (const entry of entries) {
    if (!isCandidate(entry.name, kind)) continue;
    const sourcePath = repositoryPath(entry.name, kind);
    if (!sourcePath) {
      unmapped.push({ package_path: entry.name });
      continue;
    }
    compared += 1;
    const packageHash = sha256(entry.bytes);
    let sourceBytes = null;
    let sourceHash = null;
    try {
      sourceBytes = await readFile(join(root, sourcePath));
      sourceHash = sha256(sourceBytes);
    } catch {
      // Missing is reported below with the hashes that do exist.
    }
    const row = {
      package_path: entry.name,
      repository_path: sourcePath,
      package_sha256: packageHash,
      repository_sha256: sourceHash,
    };
    if (!sourceBytes) missing.push(row);
    else if (!sourceBytes.equals(entry.bytes)) changed.push(row);
  }
  const problems = [
    ...(compared === 0
      ? ["Kein eingebetteter Repo-Datei-Kandidat im Archiv gefunden."]
      : []),
    ...unmapped.map(
      (item) => `Eingebettete Repo-Datei ohne Abbildung: ${item.package_path}`,
    ),
    ...missing.map(
      (item) =>
        `Eingebettete Repo-Datei fehlt im Arbeitsbaum: ${item.repository_path} (${item.package_path})`,
    ),
    ...changed.map(
      (item) =>
        `Stale Quelle: ${item.package_path} entspricht nicht ${item.repository_path} (${item.package_sha256} != ${item.repository_sha256})`,
    ),
  ];
  return {
    pass: problems.length === 0,
    compared,
    changed,
    missing,
    unmapped,
    problems,
  };
}

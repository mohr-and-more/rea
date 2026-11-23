import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Reports and docs, excluding target source, scanners and binary assets. */
export function isReportPath(path) {
  const value = String(path || "").replaceAll("\\", "/");
  if (!value || value.startsWith("source/")) return false;
  if (value.startsWith("audit/scripts/") || value.startsWith("audit/ui/"))
    return false;
  if (!/\.(?:json|md|txt)$/i.test(value)) return false;
  return (
    !value.includes("/") ||
    /^(?:audit|evidence|capture|surface|flows|specs|schemas)\//.test(value)
  );
}

function safeEntryPath(value) {
  const path = String(value || "")
    .replaceAll("\\", "/")
    .replace(/\/+$/, "");
  if (!path || path.startsWith("/")) return null;
  const parts = posix.normalize(path).split("/");
  if (parts.some((part) => part === ".." || part === "" || part === "."))
    return null;
  return parts.join("/");
}

/** Reads every entry and writes the package below root. Returns report bytes. */
export async function unpackZip(bytes, root) {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)), {
    useWebWorkers: false,
  });
  const reports = new Map();
  try {
    for (const entry of await reader.getEntries()) {
      const path = safeEntryPath(entry.filename);
      if (!path) throw new Error(`unsafe ZIP entry: ${entry.filename}`);
      if (entry.directory) {
        await mkdir(join(root, path), { recursive: true });
        continue;
      }
      const data = Buffer.from(
        await entry.getData(new Uint8ArrayWriter(), { useWebWorkers: false }),
      );
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
      if (isReportPath(path)) reports.set(path, data);
    }
  } finally {
    await reader.close();
  }
  return reports;
}

/** Compares report-like files from two package trees. */
export function compareReports(original, rebuilt) {
  const paths = [...new Set([...original.keys(), ...rebuilt.keys()])]
    .filter(isReportPath)
    .sort();
  const changed = [];
  const missing = [];
  for (const path of paths) {
    const left = original.get(path);
    const right = rebuilt.get(path);
    if (!left || !right) {
      missing.push({ path, side: !left ? "original" : "rebuilt" });
      continue;
    }
    const leftHash = sha256(left);
    const rightHash = sha256(right);
    if (leftHash !== rightHash)
      changed.push({ path, original: leftHash, rebuilt: rightHash });
  }
  return { compared: paths.length, changed, missing };
}

export async function reportBytes(root) {
  const reports = new Map();
  const walk = async (directory, prefix) => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    for (const entry of entries) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(join(directory, entry.name), path);
        continue;
      }
      if (!entry.isFile() || !isReportPath(path)) continue;
      reports.set(path, await readFile(join(directory, entry.name)));
    }
  };
  await walk(root, "");
  return reports;
}

export async function fileSha256(path) {
  return sha256(await readFile(path));
}

export async function removeDirectory(path) {
  await rm(path, { recursive: true, force: true }).catch(() => {});
}

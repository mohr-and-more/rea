#!/usr/bin/env node
/**
 * Installs the browser runtime the Studio needs for web captures.
 *
 * Chromium is fetched with the repository's own Playwright client into a
 * durable directory (`~/.local/share/rea/browser`), and the shared libraries it
 * links against are unpacked into the same directory from the distribution's
 * archive packages. No root privileges and no manual LD_LIBRARY_PATH are
 * required: `ui/browser-runtime.mjs` derives the library path at runtime.
 *
 * Usage: node scripts/rea-browser-setup.mjs [--browser-only|--libs-only]
 *                                           [--force] [--json]
 *
 *   --browser-only  Install Chromium only and skip libraries and fonts.
 *   --libs-only     Use an existing Chromium and install only libraries and
 *                   fonts; fail instead of downloading a browser.
 */
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME_ROOT = process.env.REA_BROWSER_HOME
  ? resolve(process.env.REA_BROWSER_HOME)
  : join(homedir(), ".local", "share", "rea", "browser");
const BROWSERS_DIR = join(RUNTIME_ROOT, "browsers");
const LIBRARY_DIR = join(RUNTIME_ROOT, "usr", "lib", "x86_64-linux-gnu");
const DOWNLOAD_DIR = join(RUNTIME_ROOT, "packages");
const INDEX_DIR = join(RUNTIME_ROOT, "indexes");
const FONT_DIR = join(RUNTIME_ROOT, "usr", "share", "fonts");
/** User font directory that fontconfig reads without extra configuration. */
const USER_FONT_DIR = join(homedir(), ".local", "share", "fonts");
const MIRROR =
  process.env.REA_UBUNTU_MIRROR || "http://archive.ubuntu.com/ubuntu";
const SUITE = process.env.REA_UBUNTU_SUITE || "noble";
const ARCH = "amd64";

const args = process.argv.slice(2);
const browserOnly = args.includes("--browser-only");
const libsOnly = args.includes("--libs-only");
const force = args.includes("--force");
const asJson = args.includes("--json");

const log = (message) => {
  if (!asJson) console.log(message);
};

const activeChildren = new Set();

/** Stop the child we own before re-raising the caller's termination signal. */
function interrupt(signal) {
  for (const child of activeChildren) child.kill(signal);
  process.kill(process.pid, signal);
}
process.once("SIGINT", () => interrupt("SIGINT"));
process.once("SIGTERM", () => interrupt("SIGTERM"));

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Library directories that count as available, managed one included. */
function libraryPath() {
  return [
    LIBRARY_DIR,
    join(
      homedir(),
      ".local",
      "chromium-deps",
      "usr",
      "lib",
      "x86_64-linux-gnu",
    ),
  ].join(":");
}

function run(command, commandArgs, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: ROOT,
      env: { ...process.env, ...options.env },
      stdio: options.stdio || ["ignore", "pipe", "pipe"],
    });
    activeChildren.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      activeChildren.delete(child);
      reject(error);
    });
    child.on("close", (code) => {
      activeChildren.delete(child);
      resolvePromise({ ok: code === 0, code, stdout, stderr });
    });
  });
}

async function findChrome(directory = BROWSERS_DIR) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  const versions = entries
    .filter((entry) => entry.isDirectory() && /^chromium-\d+$/.test(entry.name))
    .sort((left, right) => right.name.localeCompare(left.name));
  for (const version of versions) {
    const versionDirectory = join(directory, version.name);
    if (!(await isFile(join(versionDirectory, "INSTALLATION_COMPLETE")))) {
      continue;
    }
    for (const relative of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
      const candidate = join(versionDirectory, relative);
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

/** A cancelled Playwright install may leave a version directory behind. */
async function removeIncompleteBrowsers() {
  let entries;
  try {
    entries = await readdir(BROWSERS_DIR, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^chromium-\d+$/.test(entry.name)) continue;
    const directory = join(BROWSERS_DIR, entry.name);
    if (await isFile(join(directory, "INSTALLATION_COMPLETE"))) continue;
    await rm(directory, { recursive: true, force: true });
  }
}

async function installBrowser() {
  await removeIncompleteBrowsers();
  const existing = await findChrome();
  if (existing && !force) return existing;
  const cli = join(ROOT, "node_modules", "playwright-core", "cli.js");
  if (!(await isFile(cli))) {
    throw new Error(
      "playwright-core fehlt. Führe zuerst `npm ci` im Repository aus.",
    );
  }
  log(`Chromium wird nach ${BROWSERS_DIR} installiert …`);
  await mkdir(BROWSERS_DIR, { recursive: true });
  const result = await run(process.execPath, [cli, "install", "chromium"], {
    env: { PLAYWRIGHT_BROWSERS_PATH: BROWSERS_DIR },
    stdio: "inherit",
  });
  if (!result.ok) {
    throw new Error("Die Chromium-Installation ist fehlgeschlagen.");
  }
  const installed = await findChrome();
  if (!installed) {
    throw new Error(
      `Chromium wurde installiert, aber nicht unter ${BROWSERS_DIR} gefunden.`,
    );
  }
  return installed;
}

async function missingLibraries(chrome) {
  const info = await run("ldd", [chrome], {
    env: { LD_LIBRARY_PATH: libraryPath() },
  });
  const missing = new Set();
  for (const line of `${info.stdout}${info.stderr}`.split("\n")) {
    const match = /^\s*(\S+)\s+=>\s+not found\s*$/.exec(line);
    if (match) missing.add(basename(match[1]));
  }
  return [...missing];
}

async function download(url, destination) {
  if (await isFile(destination)) return destination;
  await mkdir(dirname(destination), { recursive: true });
  // Never publish a partial download as a cache entry. A killed process may
  // leave the .part file behind; the next attempt replaces it.
  const partial = `${destination}.part`;
  await rm(partial, { force: true });
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Download fehlgeschlagen (${response.status}): ${url}`);
  }
  // Stream the response instead of buffering whole indexes in memory.
  try {
    await pipeline(
      Readable.fromWeb(response.body),
      createWriteStream(partial, { flags: "wx" }),
    );
    await rename(partial, destination);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
  return destination;
}

/** Index and package caches are disposable and must not survive an abort. */
async function removeDownloadCaches() {
  await rm(DOWNLOAD_DIR, { recursive: true, force: true });
  await rm(INDEX_DIR, { recursive: true, force: true });
}

/** Package names that ship a file matching one of the missing libraries. */
async function resolvePackages(libraryNames) {
  const contents = await download(
    `${MIRROR}/dists/${SUITE}/Contents-${ARCH}.gz`,
    join(INDEX_DIR, `Contents-${ARCH}.gz`),
  );
  const wanted = new Map(libraryNames.map((name) => [name, []]));
  const reader = createInterface({
    input: createReadStream(contents).pipe(createGunzip()),
    crlfDelay: Infinity,
  });
  for await (const line of reader) {
    const fields = line.split("\t");
    if (fields.length < 2) continue;
    const filePath = fields[0];
    const name = basename(filePath);
    for (const [library, candidates] of wanted) {
      if (name !== library && !name.startsWith(`${library}.`)) continue;
      const packages = fields[fields.length - 1]
        .split(",")
        .map((entry) => entry.slice(entry.lastIndexOf("/") + 1).trim())
        .filter(Boolean);
      for (const packageName of packages) {
        candidates.push({
          packageName,
          score: filePath === `usr/lib/x86_64-linux-gnu/${library}` ? 0 : 1,
        });
      }
    }
  }
  return wanted;
}

/** Archive file names of the packages that provide the missing libraries. */
async function resolveArchivePaths(packages) {
  const archivePaths = new Map();
  const remaining = new Set(packages);
  for (const component of ["main", "universe"]) {
    if (remaining.size === 0) break;
    let index;
    try {
      index = await download(
        `${MIRROR}/dists/${SUITE}/${component}/binary-${ARCH}/Packages.gz`,
        join(INDEX_DIR, `Packages-${SUITE}-${component}-${ARCH}.gz`),
      );
    } catch {
      continue;
    }
    const reader = createInterface({
      input: createReadStream(index).pipe(createGunzip()),
      crlfDelay: Infinity,
    });
    let current = null;
    for await (const line of reader) {
      if (line.startsWith("Package: ")) {
        current = line.slice("Package: ".length).trim();
      } else if (line.startsWith("Filename: ") && current) {
        if (remaining.has(current)) {
          archivePaths.set(current, line.slice("Filename: ".length).trim());
          remaining.delete(current);
        }
      }
    }
  }
  return archivePaths;
}

/**
 * Builds a working link for a library that only arrived as a dangling symlink.
 * Some packages ship `libX.so.N -> libOther.so.N`, which would otherwise shadow
 * the real file of a second candidate package.
 */
async function repairLibraryLink(library) {
  const link = join(LIBRARY_DIR, library);
  const info = await lstat(link).catch(() => null);
  if (info && !info.isSymbolicLink()) return false;
  if (info && (await realpath(link).catch(() => null))) return false;
  if (info) await unlink(link).catch(() => undefined);
  const entries = await readdir(LIBRARY_DIR).catch(() => []);
  const target = entries.find(
    (name) => name.startsWith(`${library}.`) && !name.endsWith(library),
  );
  if (!target || !(await isFile(join(LIBRARY_DIR, target)))) return false;
  await symlink(target, link);
  log(`Bibliothek ${library} auf ${target} verlinkt.`);
  return true;
}

/** Downloads and unpacks archive packages into the runtime root. */
async function extractPackages(packageNames) {
  const archivePaths = await resolveArchivePaths(packageNames);
  const extracted = [];
  for (const [packageName, archivePath] of archivePaths) {
    log(`Paket ${packageName} wird entpackt …`);
    const archive = await download(
      `${MIRROR}/${archivePath}`,
      join(DOWNLOAD_DIR, basename(archivePath)),
    );
    const unpacked = await run("dpkg-deb", ["-x", archive, RUNTIME_ROOT]);
    if (!unpacked.ok) {
      throw new Error(
        `Paket ${packageName} konnte nicht entpackt werden: ${unpacked.stderr.trim()}`,
      );
    }
    extracted.push(packageName);
  }
  return extracted;
}

/**
 * Installs a font family into the user font directory, so captures render text
 * instead of empty boxes. Chromium's capture environment only forwards HOME,
 * and fontconfig scans `~/.local/share/fonts` by default.
 */
async function installFonts() {
  const source = join(FONT_DIR, "truetype", "dejavu");
  let available = [];
  try {
    available = await readdir(source);
  } catch {
    available = [];
  }
  if (available.length === 0) {
    await extractPackages(["fonts-dejavu-core"]);
    available = await readdir(source).catch(() => []);
  }
  const families = available.filter((name) => name.endsWith(".ttf"));
  if (families.length === 0) {
    throw new Error(
      "Das Paket fonts-dejavu-core enthielt keine Schriftdateien.",
    );
  }
  await mkdir(USER_FONT_DIR, { recursive: true });
  let copied = 0;
  for (const family of families) {
    const sourcePath = join(source, family);
    const destination = join(USER_FONT_DIR, family);
    const sourceInfo = await stat(sourcePath);
    const destinationInfo = await stat(destination).catch(() => null);
    if (destinationInfo?.isFile() && destinationInfo.size === sourceInfo.size) {
      continue;
    }
    const partial = `${destination}.part`;
    await rm(partial, { force: true });
    try {
      await copyFile(sourcePath, partial);
      await rename(partial, destination);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    copied += 1;
  }
  if (copied > 0)
    log(`${copied} Schriftdateien nach ${USER_FONT_DIR} kopiert.`);
  return [];
}

async function installLibraries(chrome) {
  await mkdir(LIBRARY_DIR, { recursive: true });
  for (let pass = 0; pass < 3; pass += 1) {
    const missing = await missingLibraries(chrome);
    if (missing.length === 0) return [];
    log(`Fehlende Bibliotheken: ${missing.join(", ")}`);
    const wanted = await resolvePackages(missing);
    const ordered = [];
    for (const candidates of wanted.values()) {
      const unique = new Map();
      for (const candidate of candidates) {
        const previous = unique.get(candidate.packageName);
        if (previous === undefined || candidate.score < previous) {
          unique.set(candidate.packageName, candidate.score);
        }
      }
      ordered.push(
        ...[...unique]
          .sort((left, right) => left[1] - right[1])
          .map(([packageName]) => packageName),
      );
    }
    if (ordered.length === 0) {
      throw new Error(
        `Für ${missing.join(", ")} wurde kein Paket im ${SUITE}-Archiv gefunden.`,
      );
    }
    const downloaded = await extractPackages(ordered);
    if (downloaded.length === 0 && pass === 0) {
      throw new Error("Keine Pakete für die fehlenden Bibliotheken gefunden.");
    }
    for (const library of await missingLibraries(chrome)) {
      await repairLibraryLink(library);
    }
  }
  return missingLibraries(chrome);
}

async function verify(chrome) {
  const env = { LD_LIBRARY_PATH: libraryPath() };
  const version = await run(chrome, ["--version"], { env });
  if (!version.ok) {
    throw new Error(
      `Der Browser startet nicht: ${`${version.stdout}${version.stderr}`.trim()}`,
    );
  }
  return `${version.stdout}${version.stderr}`.trim();
}

async function main() {
  if (process.platform !== "linux") {
    const chrome = libsOnly ? await findChrome() : await installBrowser();
    return {
      ok: Boolean(chrome),
      browser: chrome,
      libraries: [],
      detail: "Bibliotheken werden nur unter Linux verwaltet.",
    };
  }
  await mkdir(RUNTIME_ROOT, { recursive: true });
  await removeDownloadCaches();
  try {
    const chrome = libsOnly ? await findChrome() : await installBrowser();
    if (!chrome) {
      throw new Error(
        "Es ist kein Chromium-Build vorhanden. Starte ohne --libs-only.",
      );
    }
    const libraries = browserOnly ? [] : await installLibraries(chrome);
    const fontIssues = browserOnly ? [] : await installFonts();
    const version = await verify(chrome);
    return {
      ok: libraries.length === 0 && fontIssues.length === 0,
      browser: chrome,
      libraries: [...libraries, ...fontIssues],
      version,
    };
  } finally {
    // Indexes and archives are only needed while installing; both are large
    // and can be fetched again. Removing them on failure also discards a
    // partly written cache before the retry.
    await removeDownloadCaches();
  }
}

try {
  const result = await main();
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log("");
    console.log(`Browser: ${result.browser}`);
    if (result.version) console.log(`Version: ${result.version}`);
    console.log(
      result.libraries.length === 0
        ? "Alle Bibliotheken sind vorhanden."
        : `Weiterhin fehlend: ${result.libraries.join(", ")}`,
    );
  }
  process.exit(result.ok ? 0 : 1);
} catch (error) {
  console.error(
    `Browser-Einrichtung fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}

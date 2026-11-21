/**
 * Managed browser runtime for the Studio.
 *
 * The browser and the shared libraries it needs live in a durable directory
 * under the user's home, not in the disposable Playwright cache. That keeps a
 * capture ready after a Studio restart or a restored workspace, and the
 * library path is derived here instead of being required in the environment.
 */
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

/** Durable root that survives restarts of the Studio and of the workspace. */
export const BROWSER_RUNTIME_ROOT = join(
  homedir(),
  ".local",
  "share",
  "rea",
  "browser",
);
/** Playwright lays its browser builds out below this directory. */
export const MANAGED_BROWSERS_DIR = join(BROWSER_RUNTIME_ROOT, "browsers");
/** Libraries unpacked by `scripts/rea-browser-setup.mjs`. */
export const MANAGED_LIBRARY_DIR = join(
  BROWSER_RUNTIME_ROOT,
  "usr",
  "lib",
  "x86_64-linux-gnu",
);

/** Library directory used by earlier manual setups; still supported. */
const LEGACY_LIBRARY_DIRS = [
  join(homedir(), ".local", "chromium-deps", "usr", "lib", "x86_64-linux-gnu"),
];

/** Existing library directories, managed one first. */
export function browserLibraryDirectories() {
  return [MANAGED_LIBRARY_DIR, ...LEGACY_LIBRARY_DIRS].filter((directory) =>
    existsSync(directory),
  );
}

/**
 * Prepends the managed library directories to LD_LIBRARY_PATH, which the
 * capture passes on to the browser process. Idempotent, so it can run on every
 * start without growing the environment.
 */
export function applyBrowserRuntimeEnvironment(env = process.env) {
  const directories = browserLibraryDirectories();
  if (directories.length === 0) return env;
  const current = String(env.LD_LIBRARY_PATH || "")
    .split(delimiter)
    .filter(Boolean);
  const additions = directories.filter(
    (directory) => !current.includes(directory),
  );
  if (additions.length === 0) return env;
  env.LD_LIBRARY_PATH = [...additions, ...current].join(delimiter);
  return env;
}

/** Newest Chromium executable inside the managed browser directory. */
export async function findManagedChrome(directory = MANAGED_BROWSERS_DIR) {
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
    for (const relative of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
      const candidate = join(directory, version.name, relative);
      if (existsSync(candidate)) return resolve(candidate);
    }
  }
  return null;
}

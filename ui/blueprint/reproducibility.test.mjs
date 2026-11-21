import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "vitest";

/**
 * The committed archive is the deliverable, so its identity is checked here and
 * not pinned in prose: every run rebuilds the package at the documented
 * `produced_at` and compares the bytes with `dist/`.
 */

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BUILD = join(ROOT, "scripts", "blueprint-build.mjs");
const COMMITTED = join(ROOT, "dist", "blueprint-1.0.0-corpus.zip");
const run = promisify(execFile);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The build claims to need no ambient module resolution; hold it to that. */
function buildEnvironment() {
  const env = { ...process.env };
  delete env.NODE_PATH;
  delete env.NODE_OPTIONS;
  return env;
}

async function checkArchive(args = []) {
  try {
    const { stdout, stderr } = await run(
      process.execPath,
      [BUILD, "--check", ...args],
      { cwd: ROOT, env: buildEnvironment() },
    );
    return { status: 0, stdout, stderr };
  } catch (error) {
    return { status: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

async function withTemporaryArchive(bytes) {
  const directory = await mkdtemp(join(tmpdir(), "rea-blueprint-check-"));
  const archive = join(directory, "archive.zip");
  if (bytes) await writeFile(archive, bytes);
  return {
    archive,
    directory,
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

test("a fresh build reproduces the committed archive byte for byte", async () => {
  const committed = await readFile(COMMITTED);
  const result = await checkArchive();

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Identisch\./);

  const digests = [...result.stdout.matchAll(/\b[0-9a-f]{64}\b/g)].map(
    (match) => match[0],
  );
  assert.equal(digests.length, 2, result.stdout);
  assert.equal(digests[0], digests[1], result.stdout);
  assert.equal(digests[0], sha256(committed));
});

test("a differing archive fails the check instead of a pinned digest", async () => {
  const bytes = Buffer.from(await readFile(COMMITTED));
  bytes[Math.floor(bytes.length / 2)] ^= 0x01;
  const temporary = await withTemporaryArchive(bytes);

  try {
    const result = await checkArchive(["--archive", temporary.archive]);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /Abweichung/);
  } finally {
    await temporary.cleanup();
  }
});

test("a missing archive fails the check", async () => {
  const temporary = await withTemporaryArchive();

  try {
    const result = await checkArchive(["--archive", temporary.archive]);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /Fehlt:/);
  } finally {
    await temporary.cleanup();
  }
});

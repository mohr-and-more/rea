import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
const CLEAN = join(ROOT, "scripts", "clean-build-output.mjs");
const DOCS_TURBO = join(ROOT, "scripts", "run-docs-turbo.mjs");
const PRESERVED_FILE = join(ROOT, "scripts", "lib", "preserved-file.mjs");
const TURBO = join(ROOT, "turbo.json");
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

test("cleaning the build output keeps the committed archive", async () => {
  const root = await mkdtemp(join(tmpdir(), "rea-clean-dist-"));
  try {
    await mkdir(join(root, "scripts"), { recursive: true });
    await mkdir(join(root, "dist"), { recursive: true });
    await cp(CLEAN, join(root, "scripts", "clean-build-output.mjs"));
    await writeFile(
      join(root, "dist", "blueprint-1.0.0-corpus.zip"),
      "committed archive",
    );
    await writeFile(join(root, "dist", "runtime.js"), "stale build output");

    await run(
      process.execPath,
      [join(root, "scripts", "clean-build-output.mjs")],
      { cwd: root },
    );

    assert.equal(
      await readFile(join(root, "dist", "blueprint-1.0.0-corpus.zip"), "utf8"),
      "committed archive",
    );
    await assert.rejects(readFile(join(root, "dist", "runtime.js")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the compile cache does not own the committed archive", async () => {
  const turbo = JSON.parse(await readFile(TURBO, "utf8"));
  const outputs = turbo.tasks.compile.outputs;
  assert.equal(
    outputs.includes("!dist/blueprint-1.0.0-corpus.zip"),
    true,
    "Turbo must not cache-restore over the committed deliverable",
  );
  assert.equal(outputs.includes("dist/blueprint-1.0.0-corpus.zip"), false);
});

test("docs check runs Turbo through the archive-preserving wrapper", async () => {
  const packageJson = JSON.parse(
    await readFile(join(ROOT, "package.json"), "utf8"),
  );
  assert.match(packageJson.scripts["docs:check"], /run-docs-turbo\.mjs/u);
});

const withDocsTurboFixture = async (turboSource) => {
  const root = await mkdtemp(join(tmpdir(), "rea-docs-turbo-"));
  await mkdir(join(root, "scripts", "lib"), { recursive: true });
  await mkdir(join(root, "dist"));
  await cp(DOCS_TURBO, join(root, "scripts", "run-docs-turbo.mjs"));
  await cp(PRESERVED_FILE, join(root, "scripts", "lib", "preserved-file.mjs"));
  await writeFile(join(root, "scripts", "run-turbo.mjs"), turboSource);
  const archive = join(root, "dist", "blueprint-1.0.0-corpus.zip");
  await writeFile(archive, "committed archive");
  return { archive, root };
};

test("a docs Turbo run restores the committed archive after deleting it", async () => {
  const { archive, root } = await withDocsTurboFixture(
    'import { rm } from "node:fs/promises";\nawait rm("dist/blueprint-1.0.0-corpus.zip", { force: true });\n',
  );
  try {
    await run(process.execPath, [join(root, "scripts", "run-docs-turbo.mjs")], {
      cwd: root,
    });
    assert.equal(await readFile(archive, "utf8"), "committed archive");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a failed docs Turbo run also restores the committed archive", async () => {
  const { archive, root } = await withDocsTurboFixture(
    'import { rm } from "node:fs/promises";\nawait rm("dist/blueprint-1.0.0-corpus.zip", { force: true });\nprocess.exitCode = 1;\n',
  );
  try {
    await assert.rejects(
      run(process.execPath, [join(root, "scripts", "run-docs-turbo.mjs")], {
        cwd: root,
      }),
    );
    assert.equal(await readFile(archive, "utf8"), "committed archive");
  } finally {
    await rm(root, { recursive: true, force: true });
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

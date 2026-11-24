import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { Bundle } from "../blueprint-zip.mjs";
import { compareEmbeddedRepoFiles } from "./embedded-repo-files.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function workingTree() {
  const root = await mkdtemp(join(tmpdir(), "rea-embedded-tree-"));
  const files = new Map([
    ["scripts/check.mjs", Buffer.from("export const value = 1;\n")],
    [
      "scripts/blueprint-reproduce-fidelity.mjs",
      Buffer.from("export const reproduced = true;\n"),
    ],
    ["ui/blueprint/proofs.mjs", Buffer.from("export const proofs = [];\n")],
    ["ui/blueprint/render.mjs", Buffer.from("export const rendered = true;\n")],
    [
      "ui/blueprint/schemas/claims.schema.json",
      Buffer.from('{"schema":"claims"}\n'),
    ],
    [
      "ui/blueprint/corpus/web-fixture/rebuild/index.html",
      Buffer.from("<html>fixture</html>\n"),
    ],
    [
      "ui/blueprint/corpus/web-fixture/fidelity/rebuild-report.json",
      Buffer.from('{"verdict":"pass"}\n'),
    ],
  ]);
  for (const [path, bytes] of files) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), bytes);
  }
  return {
    cleanup: () => rm(root, { recursive: true, force: true }),
    files,
    root,
  };
}

function archive(files, kind) {
  const packagePath = (path) =>
    path === "ui/blueprint/corpus/web-fixture/fidelity/rebuild-report.json"
      ? "audit/fidelity-report.json"
      : kind === "corpus" && path.startsWith("ui/blueprint/corpus/web-fixture/")
        ? `audit/${path.slice("ui/blueprint/corpus/web-fixture/".length)}`
        : path === "ui/blueprint/proofs.mjs"
          ? "audit/mutate.mjs"
          : path === "scripts/blueprint-reproduce-fidelity.mjs"
            ? "audit/scripts/reproduce-fidelity.mjs"
            : path === "ui/blueprint/render.mjs"
              ? "audit/ui/blueprint/render.mjs"
              : path === "scripts/check.mjs"
                ? "audit/scripts/check.mjs"
                : path === "ui/blueprint/schemas/claims.schema.json"
                  ? "schemas/claims.schema.json"
                  : path;
  const bundle = new Bundle();
  for (const [path, bytes] of files) bundle.addData(packagePath(path), bytes);
  return bundle.toBuffer(new Date("2026-11-01T00:00:00.000Z"));
}

test("matching embedded repository files pass file by file", async () => {
  const tree = await workingTree();
  try {
    const bytes = archive(tree.files, "corpus");
    const result = await compareEmbeddedRepoFiles({
      archive: bytes,
      root: tree.root,
      kind: "corpus",
    });
    assert.equal(result.pass, true, JSON.stringify(result.problems));
    assert.equal(result.compared, 7);
    assert.deepEqual(result.changed, []);
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.unmapped, []);
  } finally {
    await tree.cleanup();
  }
});

test("a stale working-tree source fails with both paths and hashes", async () => {
  const tree = await workingTree();
  try {
    const bytes = archive(tree.files, "rea");
    const stale = Buffer.from("export const value = 2;\n");
    await writeFile(join(tree.root, "scripts/check.mjs"), stale);
    const result = await compareEmbeddedRepoFiles({
      archive: bytes,
      root: tree.root,
      kind: "rea",
    });
    assert.equal(result.pass, false);
    assert.equal(result.compared, 5);
    assert.equal(result.changed.length, 1);
    assert.deepEqual(Object.keys(result.changed[0]), [
      "package_path",
      "repository_path",
      "package_sha256",
      "repository_sha256",
    ]);
    assert.equal(result.changed[0].package_path, "audit/scripts/check.mjs");
    assert.equal(result.changed[0].repository_path, "scripts/check.mjs");
    assert.equal(result.changed[0].repository_sha256, sha256(stale));
    assert.match(
      result.problems[0],
      /Stale Quelle: audit\/scripts\/check\.mjs/,
    );
  } finally {
    await tree.cleanup();
  }
});

test("a missing repository source fails closed", async () => {
  const tree = await workingTree();
  try {
    await rm(join(tree.root, "ui/blueprint/render.mjs"));
    const bytes = archive(tree.files, "rea");
    const result = await compareEmbeddedRepoFiles({
      archive: bytes,
      root: tree.root,
      kind: "rea",
    });
    assert.equal(result.pass, false, JSON.stringify(result));
    assert.equal(result.missing.length, 1);
    assert.equal(result.missing[0].repository_path, "ui/blueprint/render.mjs");
    assert.deepEqual(result.unmapped, []);
  } finally {
    await tree.cleanup();
  }
});

test("an archive without embedded repository files fails closed", async () => {
  const tree = await workingTree();
  try {
    const bytes = archive(
      new Map([["README.txt", Buffer.from("not embedded\n")]]),
      "rea",
    );
    const result = await compareEmbeddedRepoFiles({
      archive: bytes,
      root: tree.root,
      kind: "rea",
    });
    assert.equal(result.pass, false);
    assert.equal(result.compared, 0);
    assert.deepEqual(result.changed, []);
    assert.deepEqual(result.missing, []);
    assert.match(result.problems[0], /Kein eingebetteter Repo-Datei-Kandidat/);
  } finally {
    await tree.cleanup();
  }
});

test("the comparison reads the archive and never changes its bytes", async () => {
  const tree = await workingTree();
  try {
    const bytes = archive(tree.files, "corpus");
    const before = Buffer.from(bytes);
    await compareEmbeddedRepoFiles({
      archive: bytes,
      root: tree.root,
      kind: "corpus",
    });
    assert.equal(bytes.equals(before), true);
  } finally {
    await tree.cleanup();
  }
});

test("invalid caller input is a failed report, not a thrown check", async () => {
  const result = await compareEmbeddedRepoFiles({
    archive: Buffer.from("not-a-zip"),
    root: ".",
    kind: "rea",
  });
  assert.equal(result.pass, false);
  assert.equal(result.problems.length, 1);
});

test("every individually missing embedded source is reported exactly once", async () => {
  const tree = await workingTree();
  try {
    const bytes = archive(tree.files, "rea");
    const mapped = [...tree.files.keys()].filter(
      (path) => !path.startsWith("ui/blueprint/corpus/"),
    );
    assert.equal(mapped.length, 5);
    for (const path of mapped) {
      await rm(join(tree.root, path));
      const result = await compareEmbeddedRepoFiles({
        archive: bytes,
        root: tree.root,
        kind: "rea",
      });
      assert.equal(result.pass, false, path);
      assert.equal(result.compared, 5, path);
      assert.deepEqual(result.changed, [], path);
      assert.deepEqual(result.unmapped, [], path);
      assert.deepEqual(
        result.missing.map((item) => item.repository_path),
        [path],
        path,
      );
      assert.match(result.problems[0], /fehlt im Arbeitsbaum/, path);
      await writeFile(join(tree.root, path), tree.files.get(path));
    }
  } finally {
    await tree.cleanup();
  }
});

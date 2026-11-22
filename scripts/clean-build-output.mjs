import { readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

// `dist/blueprint-1.0.0-corpus.zip` is the one committed file under `dist`: it
// is the shipped deliverable, not build output. A docs run invokes `compile`,
// and deleting the archive here removed a committed package from the worktree.
// The compile task's Turbo outputs exclude it for the same reason.
const KEEP = new Set(["blueprint-1.0.0-corpus.zip"]);

const entries = await readdir(dist).catch(() => []);
for (const entry of entries) {
  if (KEEP.has(entry)) continue;
  await rm(join(dist, entry), { recursive: true, force: true });
}

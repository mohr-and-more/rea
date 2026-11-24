import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, test } from "vitest";

const execFileAsync = promisify(execFile);
const SCRIPT = fileURLToPath(
  new URL("../../scripts/replay-verify.mjs", import.meta.url),
);
const directories = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function runLive(inventory) {
  const root = await mkdtemp(join(tmpdir(), "rea-replay-live-"));
  directories.push(root);
  if (inventory !== undefined) {
    await mkdir(join(root, "evidence"), { recursive: true });
    await writeFile(
      join(root, "evidence/service-inventory.json"),
      typeof inventory === "string" ? inventory : JSON.stringify(inventory),
      "utf8",
    );
  }
  const receipt = join(root, "receipt.json");
  let error = null;
  try {
    await execFileAsync(
      process.execPath,
      [SCRIPT, root, "--live", "http://127.0.0.1:1", "--receipt", receipt],
      { timeout: 20000 },
    );
  } catch (caught) {
    error = caught;
  }
  return {
    error,
    receipt: JSON.parse(await readFile(receipt, "utf8")),
  };
}

function liveCheck(receipt) {
  return receipt.checks.find((check) => check.id === "live.comparison");
}

test("a live run without a service inventory fails closed", async () => {
  const { error, receipt } = await runLive(undefined);
  const comparison = liveCheck(receipt);

  assert.equal(error?.code, 1);
  assert.equal(receipt.mode, "live");
  assert.equal(receipt.pass, false);
  assert.equal(receipt.exit_code, 1);
  assert.equal(comparison?.pass, false);
  assert.match(comparison?.detail?.problems?.[0] ?? "", /service-inventory/);
});

test("a live run with a malformed service inventory fails before capture", async () => {
  const { error, receipt } = await runLive({});
  const comparison = liveCheck(receipt);

  assert.equal(error?.code, 1);
  assert.equal(receipt.mode, "live");
  assert.equal(receipt.pass, false);
  assert.equal(comparison?.pass, false);
  assert.match(comparison?.detail?.problems?.[0] ?? "", /calls\[\]-Inventar/);
});

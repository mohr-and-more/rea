import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { buildBlueprint } from "./blueprint.mjs";

const CAPTURE = {
  url: "https://shop.test/",
  final_url: "https://shop.test/",
  completeness: { status: "complete" },
  steps: [
    {
      action: "goto",
      status: 200,
      after_url: "https://shop.test/",
      elapsed_ms: 12,
      artifacts: {
        dom: {
          state: "captured",
          value: {
            text: [
              '<html lang="de"><head><title>Shop</title></head><body>',
              '<main><h1>Shop</h1><button id="buy" type="button">Kaufen</button>',
              '<a href="/orders">Bestellungen</a></main>',
              "</body></html>",
            ].join(""),
          },
        },
      },
    },
  ],
  events: {
    items: [
      {
        kind: "request",
        transaction_id: "t1",
        sequence: 1,
        method: "POST",
        url: {
          url: "https://shop.test/api/orders",
          origin: "https://shop.test",
        },
        resource_type: "fetch",
      },
      {
        kind: "response",
        transaction_id: "t1",
        sequence: 2,
        status: 201,
        url: {
          url: "https://shop.test/api/orders",
          origin: "https://shop.test",
        },
        resource_type: "fetch",
      },
    ],
  },
};

async function prepareCapture() {
  const root = await mkdtemp(join(tmpdir(), "rea-bp-capture-"));
  const capturePath = join(root, "capture.json");
  await writeFile(capturePath, JSON.stringify(CAPTURE, null, 2), "utf8");
  return capturePath;
}

async function build(capturePath) {
  const artifactsDir = await mkdtemp(join(tmpdir(), "rea-bp-out-"));
  const result = await buildBlueprint({
    kind: "web",
    target: "https://shop.test/",
    input: { web: { capture: capturePath } },
    artifactsDir,
    includeSources: false,
    reaVersion: "rea-test",
    // A capture without routes or assets closes at ratio < 1, so the fail-closed
    // gate only writes it on the explicit allowIncomplete path (stage 3).
    allowIncomplete: true,
    onProgress: () => {},
  });
  return result;
}

test("buildBlueprint writes a version 2 package with a manifest", async () => {
  const capturePath = await prepareCapture();
  const result = await build(capturePath);
  const blueprint = JSON.parse(
    await readFile(join(result.dir, "blueprint.json"), "utf8"),
  );
  assert.equal(blueprint.schema_version, 2);
  assert.match(blueprint.id, /^bp-[0-9a-f]{16}$/);
  assert.equal("generated_at" in blueprint, false);
  assert.equal(blueprint.claims.length > 0, true);
  assert.equal(blueprint.ceiling.ceiling, "executed");

  const manifest = JSON.parse(
    await readFile(join(result.dir, "MANIFEST.json"), "utf8"),
  );
  assert.match(
    manifest.produced_at,
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
  );
  for (const claim of blueprint.claims) {
    for (const ref of claim.evidence ?? []) {
      const file = manifest.files.find((entry) => entry.path === ref.path);
      assert.ok(file, `${claim.id} cites the packaged ${ref.path}`);
      assert.equal(
        ref.sha256,
        file.sha256,
        `${claim.id} must record the packaged digest of ${ref.path}`,
      );
    }
  }

  const paths = manifest.files.map((file) => file.path);
  for (const expected of [
    "BLUEPRINT.md",
    "AGENT-PROMPT.md",
    "blueprint.json",
    "schemas/claims.schema.json",
  ]) {
    assert.equal(paths.includes(expected), true, expected);
  }
  assert.equal(paths.includes("MANIFEST.json"), false);
  await readFile(join(result.dir, "schemas/claims.schema.json"), "utf8");

  const prompt = await readFile(join(result.dir, "AGENT-PROMPT.md"), "utf8");
  assert.match(prompt, new RegExp(`${blueprint.evidence.length} Belegdatei`));
  assert.match(prompt, /blueprint-verify\.mjs/);
  assert.doesNotMatch(prompt, /Dateien, davon/);

  const plan = blueprint.completeness.checks.find(
    (check) => check.id === "plan",
  );
  assert.equal(plan.ok, true, plan.detail);
  assert.equal(plan.limit, undefined);
  assert.equal(
    plan.evidence.some((entry) => entry.path === "BLUEPRINT.md"),
    true,
  );
});

test("two runs over the same capture produce identical documents", async () => {
  const capturePath = await prepareCapture();
  const first = await build(capturePath);
  const second = await build(capturePath);
  for (const name of ["blueprint.json", "BLUEPRINT.md", "AGENT-PROMPT.md"]) {
    assert.equal(
      await readFile(join(first.dir, name), "utf8"),
      await readFile(join(second.dir, name), "utf8"),
      name,
    );
  }
});

test("the document keeps the three claim kinds apart", async () => {
  const capturePath = await prepareCapture();
  const result = await build(capturePath);
  const markdown = await readFile(join(result.dir, "BLUEPRINT.md"), "utf8");
  assert.match(markdown, /## 5\. Beobachtet \(observed\)/);
  assert.match(markdown, /## 6\. Abgeleitet \(derived\)/);
  assert.match(markdown, /## 7\. Angenommen \(assumed\)/);
  assert.match(markdown, /\*\*Ceiling:\*\* executed/);
  assert.match(markdown, /## 10\. Beweise im Paket/);
});

test("worker markdown negotiation and pixel equality stay explicit open points", async () => {
  const root = await mkdtemp(join(tmpdir(), "rea-bp-worker-"));
  const source = join(root, "source");
  await mkdir(source, { recursive: true });
  await writeFile(
    join(source, "worker.mjs"),
    "export default { async fetch() { return new Response('ok'); } };\n",
    "utf8",
  );
  await writeFile(
    join(source, "wrangler.toml"),
    'name = "test-worker"\nmain = "worker.mjs"\n',
    "utf8",
  );
  const capture = {
    ...CAPTURE,
    steps: [
      {
        ...CAPTURE.steps[0],
        artifacts: {
          ...CAPTURE.steps[0].artifacts,
          screenshot: {
            state: "captured",
            value: { data_base64: "iVBORw0KGgo=" },
          },
        },
      },
    ],
  };
  const capturePath = join(root, "capture.json");
  await writeFile(capturePath, JSON.stringify(capture), "utf8");
  const result = await buildBlueprint({
    kind: "web",
    target: "https://shop.test/",
    input: { web: { capture: capturePath, source } },
    artifactsDir: join(root, "out"),
    includeSources: true,
    allowIncomplete: true,
    reaVersion: "rea-test",
    onProgress: () => {},
  });
  const blueprint = JSON.parse(
    await readFile(join(result.dir, "blueprint.json"), "utf8"),
  );
  const worker = blueprint.open_questions.find((item) =>
    /Markdown-Aushandlung/.test(item.question),
  );
  const pixels = blueprint.open_questions.find((item) =>
    /pixelweise/.test(item.question),
  );
  assert.ok(worker, "worker open question is missing");
  assert.ok(pixels, "screenshot open question is missing");
  assert.match(worker.why, /nicht live verifiziert/);
  assert.match(worker.how, /Fehlend:/);
  assert.match(pixels.why, /Pixel-Diff/);
  assert.match(pixels.how, /Fehlend:/);
  assert.ok(blueprint.coverage.ratio < 1);
  assert.equal(blueprint.gate.ok, true);
  assert.ok(blueprint.completeness.score < 100);
  const claims = blueprint.claims.filter(
    (claim) =>
      claim.kind === "assumed" &&
      /Markdown-Aushandlung|pixelweise/.test(claim.statement),
  );
  assert.equal(claims.length, 2);
  for (const claim of claims) {
    assert.match(claim.assumption.impact, /nicht live|Pixel-Diff/);
    assert.match(claim.assumption.resolution, /Fehlend:/);
  }
  const ledger = JSON.parse(
    await readFile(join(result.dir, "ledger.json"), "utf8"),
  );
  assert.ok(
    ledger.entries.filter((entry) => entry.class === "open-question").length >=
      3,
    "the worker and screenshot gaps must be ledger entries",
  );
  for (const name of ["BLUEPRINT.md", "AGENT-PROMPT.md", "README.txt"]) {
    const text = await readFile(join(result.dir, name), "utf8");
    assert.match(text, /Markdown-Aushandlung/);
    assert.match(text, /pixelweise/);
    assert.match(text, /Fehlend:/);
  }
});

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { Bundle } from "../blueprint-zip.mjs";
import { buildManifest } from "./manifest.mjs";
import { runFidelity } from "./fidelity.mjs";

const BLUEPRINT = {
  schema: "rea.blueprint",
  schema_version: 2,
  id: "bp-0123456789abcdef",
  target: { kind: "web", name: "Shop", input: "https://shop.test/" },
  ceiling: { requested: "executed", ceiling: "executed", downgraded_by: [] },
  acceptance: ["Die Startseite rendert."],
  claims: [],
  evidence: [],
};

const ACCEPTANCE = {
  schema: "rea.blueprint.acceptance",
  schema_version: 1,
  checks: [
    {
      id: "acceptance.structure.index",
      kind: "structure",
      criterion: "Die Startseite rendert.",
      fixture: "index.html",
      paths: ["index.html"],
    },
    {
      id: "acceptance.structure.orders",
      kind: "structure",
      criterion: "Die Bestellseite liegt im Rebuild.",
      fixture: "orders.html",
      paths: ["orders.html"],
    },
  ],
};

const CAPTURE = {
  steps: [{ action: "goto", after_url: "https://shop.test/", status: 200 }],
  events: {
    items: [
      {
        kind: "request",
        transaction_id: "t1",
        method: "GET",
        url: { url: "https://shop.test/api/orders" },
      },
      {
        kind: "response",
        transaction_id: "t1",
        status: 200,
        url: { url: "https://shop.test/api/orders" },
      },
    ],
  },
};

async function writePackage({ tamper = false, http = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "rea-fidelity-package-"));
  const files = {
    "blueprint.json": `${JSON.stringify(BLUEPRINT, null, 2)}\n`,
    "acceptance.json": `${JSON.stringify(
      http
        ? {
            ...ACCEPTANCE,
            checks: [
              ...ACCEPTANCE.checks,
              {
                id: "acceptance.http.orders",
                kind: "http",
                criterion: "Die Aufnahme nennt die Bestellungen.",
                fixture: "evidence/web-capture.json",
                requests: [
                  {
                    selector: { type: "request", index: 0 },
                    expect: { status: 200 },
                  },
                ],
              },
            ],
          }
        : ACCEPTANCE,
      null,
      2,
    )}\n`,
  };
  if (http) {
    files["evidence/web-capture.json"] =
      `${JSON.stringify(CAPTURE, null, 2)}\n`;
    await mkdir(join(dir, "evidence"), { recursive: true });
  }
  const manifest = buildManifest({
    files,
    ceiling: "executed",
    compiler: "blueprint-claim-compiler@1",
    produced_at: "2026-11-20T12:00:00.000Z",
  });
  for (const [name, body] of Object.entries(files)) {
    await writeFile(join(dir, name), body, "utf8");
  }
  await writeFile(
    join(dir, "MANIFEST.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  if (tamper) {
    await writeFile(join(dir, "blueprint.json"), "{}\n", "utf8");
  }
  return dir;
}

async function writeRebuild({ withOrders = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "rea-fidelity-rebuild-"));
  await writeFile(join(dir, "index.html"), "<html><body>Shop</body></html>\n");
  if (withOrders) {
    await writeFile(
      join(dir, "orders.html"),
      "<html><body>Orders</body></html>\n",
    );
  }
  return dir;
}

test("a package without a manifest is rejected", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rea-fidelity-empty-"));
  const rebuild = await writeRebuild();
  await assert.rejects(
    () => runFidelity({ package: dir, rebuild }),
    /manifest/,
  );
});

test("a manifest whose hash does not match is rejected", async () => {
  const dir = await writePackage({ tamper: true });
  const rebuild = await writeRebuild();
  await assert.rejects(
    () => runFidelity({ package: dir, rebuild }),
    (error) => {
      assert.equal(error.code, "manifest.hash_mismatch");
      return true;
    },
  );
});

test("a valid package yields a rebuild report with per-criterion verdicts", async () => {
  const dir = await writePackage();
  const rebuild = await writeRebuild();
  const report = await runFidelity({ package: dir, rebuild });
  assert.equal(report.schema, "rea.blueprint.rebuild-report");
  assert.equal(report.schema_version, 2);
  assert.deepEqual(report.package, {
    id: "bp-0123456789abcdef",
    ceiling: "executed",
  });
  assert.deepEqual(
    report.criteria.map((criterion) => [criterion.id, criterion.status]),
    [
      ["acceptance.structure.index", "passed"],
      ["acceptance.structure.orders", "passed"],
    ],
  );
  assert.deepEqual(report.summary, {
    passed: 2,
    failed: 0,
    skipped: 0,
    unexecutable: 0,
  });
  assert.equal(report.verdict, "pass");
});

test("the report declares what the run proves, and defaults to an undeclared basis", async () => {
  const dir = await writePackage();
  const rebuild = await writeRebuild();
  const defaults = await runFidelity({ package: dir, rebuild });
  assert.equal(defaults.scope.basis, "nicht deklariert");
  assert.equal(defaults.scope.original_accessible, null);
  assert.deepEqual(defaults.scope.does_not_prove, [
    "Gleichheit mit dem Originalartefakt",
  ]);

  const scope = {
    basis: "ausschließlich aus den Paketdokumenten abgeleitet",
    original_accessible: false,
    proves: "Ableitbarkeit und interne Konsistenz",
    does_not_prove: ["Gleichheit mit dem Originalartefakt"],
  };
  const declared = await runFidelity({ package: dir, rebuild, scope });
  assert.deepEqual(declared.scope, scope);
  assert.equal(declared.verdict, "pass");
});

test("the harness rejects a scope that does not say what it proves", async () => {
  const dir = await writePackage();
  const rebuild = await writeRebuild();
  await assert.rejects(
    () => runFidelity({ package: dir, rebuild, scope: { basis: "" } }),
    (error) => error.code === "blueprint.fidelity.scope",
  );
  await assert.rejects(
    () =>
      runFidelity({
        package: dir,
        rebuild,
        scope: {
          basis: "Paketdokumente",
          original_accessible: false,
          proves: "Ableitbarkeit",
          does_not_prove: [],
        },
      }),
    (error) => error.code === "blueprint.fidelity.scope",
  );
});

test("a missing rebuild file fails the criterion and the verdict", async () => {
  const dir = await writePackage();
  const rebuild = await writeRebuild({ withOrders: false });
  const report = await runFidelity({
    package: dir,
    rebuild,
    expectations: {
      classification: { "acceptance.structure.orders": "rebuild-defect" },
    },
  });
  assert.equal(report.verdict, "fail");
  assert.equal(report.summary.failed, 1);
  const failed = report.criteria.find((item) => item.status === "failed");
  assert.equal(failed.classification, "rebuild-defect");
  const passed = report.criteria.find((item) => item.status === "passed");
  assert.equal(passed.classification, undefined);
});

test("a zip package runs its http checks instead of skipping them", async () => {
  const dir = await writePackage({ http: true });
  const rebuild = await writeRebuild();
  const bundle = new Bundle();
  for (const name of [
    "MANIFEST.json",
    "blueprint.json",
    "acceptance.json",
    "evidence/web-capture.json",
  ]) {
    bundle.addData(name, await readFile(join(dir, name)));
  }
  const zip = join(await mkdtemp(join(tmpdir(), "rea-fidelity-zip-")), "p.zip");
  await writeFile(zip, bundle.toBuffer(new Date("2026-11-21T00:00:00.000Z")));

  const report = await runFidelity({ package: zip, rebuild });
  assert.equal(report.summary.skipped, 0);
  assert.equal(report.summary.passed, 3);
  assert.equal(
    report.criteria.find((item) => item.kind === "http").status,
    "passed",
  );
  assert.equal(report.verdict, "pass");
});

test("a skipped check refuses to pass the report", async () => {
  const dir = await writePackage();
  const acceptance = JSON.parse(
    await readFile(join(dir, "acceptance.json"), "utf8"),
  );
  acceptance.checks.push({
    id: "acceptance.function.unknown",
    kind: "function",
    criterion: "Eine Funktion verhält sich gleich.",
    fixture: "source/app.js",
  });
  const files = {
    "blueprint.json": `${JSON.stringify(BLUEPRINT, null, 2)}\n`,
    "acceptance.json": `${JSON.stringify(acceptance, null, 2)}\n`,
  };
  const manifest = buildManifest({
    files,
    ceiling: "executed",
    compiler: "blueprint-claim-compiler@1",
    produced_at: "2026-11-20T12:00:00.000Z",
  });
  await writeFile(join(dir, "acceptance.json"), files["acceptance.json"]);
  await writeFile(
    join(dir, "MANIFEST.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  const report = await runFidelity({
    package: dir,
    rebuild: await writeRebuild(),
  });
  assert.equal(report.summary.skipped, 1);
  assert.equal(report.criteria.at(-1).reason, "requires:function");
  assert.equal(report.verdict, "fail");
});

test("a failed criterion defaults to a blueprint defect", async () => {
  const dir = await writePackage();
  const rebuild = await writeRebuild({ withOrders: false });
  const report = await runFidelity({ package: dir, rebuild });
  const failed = report.criteria.find((item) => item.status === "failed");
  assert.equal(failed.classification, "blueprint-defect");
});

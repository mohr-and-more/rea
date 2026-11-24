import assert from "node:assert/strict";
import { test } from "vitest";
import {
  buildEvidenceIndex,
  buildReport,
  decorateVerdicts,
  emptyVerdicts,
  renderMarkdown,
  summarise,
} from "./acceptance-loop.mjs";

const ACCEPTANCE = {
  checks: [
    {
      id: "dom.one",
      criterion: "Die Startseite zeigt main und den Kaufen-Link.",
      kind: "dom",
      fixture: "surface/dom.html",
      selectors: [{ path: "main" }, { path: "#buy" }],
    },
    {
      id: "http.one",
      criterion: "Die Startseite antwortet mit 200.",
      kind: "http",
      fixture: "evidence/web-capture.json",
      requests: [{ url: "https://example.test/" }],
    },
    {
      id: "structure.one",
      criterion: "Der Storage-Vertrag liegt bei.",
      kind: "structure",
      fixture: "surface/storage.json",
      paths: ["surface/storage.json"],
    },
  ],
};

const HASHES = new Map([
  ["surface/dom.html", "a".repeat(64)],
  ["evidence/web-capture.json", "b".repeat(64)],
  ["surface/storage.json", "c".repeat(64)],
]);

function evidence() {
  return buildEvidenceIndex(ACCEPTANCE, {
    acceptanceSha256: "d".repeat(64),
    manifestHashes: HASHES,
  });
}

test("evidence points at the rule and at the expected artifact", () => {
  const index = evidence();
  const entries = index.get("dom.one");
  assert.equal(entries.length, 2);
  assert.equal(entries[0].artifact, "acceptance.json");
  assert.equal(entries[0].pointer, "acceptance.json#/checks/0");
  assert.equal(entries[0].sha256, "d".repeat(64));
  assert.equal(entries[0].role, "rule");
  assert.equal(entries[1].artifact, "surface/dom.html");
  assert.equal(entries[1].pointer, "surface/dom.html");
  assert.equal(entries[1].sha256, "a".repeat(64));
  assert.equal(entries[1].role, "expected");
  assert.equal(index.get("http.one")[0].pointer, "acceptance.json#/checks/1");
  assert.equal(
    index.get("structure.one")[0].pointer,
    "acceptance.json#/checks/2",
  );
});

test("an empty rebuild fails every criterion with a pointer and next action", () => {
  const verdicts = emptyVerdicts(ACCEPTANCE, evidence(), "empty");
  assert.equal(verdicts.length, 3);
  assert.equal(
    verdicts.every((verdict) => verdict.status === "failed"),
    true,
  );
  assert.equal(
    verdicts.every((verdict) => verdict.reason === "rebuild-empty"),
    true,
  );
  assert.equal(verdicts[0].acceptance_index, 0);
  assert.equal(verdicts[0].evidence[1].pointer, "surface/dom.html");
  assert.match(verdicts[0].next_action, /surface\/dom\.html/);
  assert.match(verdicts[0].next_action, /main/);
  assert.equal(verdicts[0].expects.selectors, 2);
  assert.equal(verdicts[0].expects.first_selector, "main");
  assert.match(verdicts[1].next_action, /https:\/\/example\.test\//);
  assert.equal(verdicts[1].expects.requests, 1);
  assert.equal(
    verdicts[2].next_action,
    "Lege surface/storage.json im Rebuild an.",
  );
});

test("string selectors and singular selectors both become a worklist entry", () => {
  const acceptance = {
    checks: [
      {
        id: "dom.strings",
        criterion: "Startseite",
        kind: "dom",
        fixture: "surface/dom.html",
        selectors: ["#buy", 'a[href="/orders"]'],
      },
      {
        id: "dom.single",
        criterion: "Kaufen-Button",
        kind: "dom",
        fixture: "surface/dom.html",
        selector: { type: "dom", path: "#buy" },
      },
      {
        id: "http.index",
        criterion: "API-Aufruf",
        kind: "http",
        fixture: "evidence/web-capture.json",
        requests: [{ selector: { type: "request", index: 3 } }],
      },
    ],
  };
  const index = buildEvidenceIndex(acceptance, {
    acceptanceSha256: "d".repeat(64),
    manifestHashes: HASHES,
  });
  const verdicts = emptyVerdicts(acceptance, index, "empty");
  assert.equal(verdicts[0].expects.selectors, 2);
  assert.equal(verdicts[0].expects.first_selector, "#buy");
  assert.match(verdicts[0].next_action, /#buy/);
  assert.equal(verdicts[1].expects.selectors, 1);
  assert.equal(verdicts[1].expects.first_selector, "#buy");
  assert.equal(verdicts[2].expects.first_request, "Transkript-Request #3");
  assert.match(verdicts[2].next_action, /Transkript-Request #3/);
});

test("an unbuilt rebuild names the missing index instead of the criterion", () => {
  const verdicts = emptyVerdicts(ACCEPTANCE, evidence(), "unbuilt");
  assert.equal(verdicts[0].reason, "rebuild-unbuilt");
  assert.match(verdicts[0].detail, /kein index\.html/i);
});

test("a present report keeps its verdicts and gains evidence", () => {
  const report = {
    criteria: [
      {
        id: "dom.one",
        acceptance_index: 0,
        status: "failed",
        detail: "main fehlt",
      },
    ],
  };
  const [decorated] = decorateVerdicts(report, ACCEPTANCE, evidence());
  assert.equal(decorated.status, "failed");
  assert.equal(decorated.detail, "main fehlt");
  assert.equal(decorated.acceptance_index, 0);
  assert.equal(decorated.evidence[0].pointer, "acceptance.json#/checks/0");
  assert.equal(decorated.evidence[1].pointer, "surface/dom.html");
  assert.equal(decorated.expects.selectors, 2);
  assert.match(decorated.next_action, /surface\/dom\.html/);
});

test("summary counts every status and completes only when all passed", () => {
  assert.deepEqual(
    summarise([
      { status: "passed" },
      { status: "failed" },
      { status: "skipped" },
      { status: "unexecutable" },
    ]),
    {
      total: 4,
      passed: 1,
      failed: 1,
      skipped: 1,
      unexecutable: 1,
      remaining: 3,
      complete: false,
    },
  );
  assert.equal(summarise([{ status: "passed" }]).complete, true);
  assert.equal(summarise([]).complete, false);
});

test("markdown lists open criteria with rule and fixture pointers", () => {
  const report = buildReport({
    packageInfo: { id: "pkg" },
    rebuild: { path: "/tmp/rebuild", dom: null },
    state: "empty",
    verdicts: emptyVerdicts(ACCEPTANCE, evidence(), "empty"),
    generatedAt: "2026-01-01T00:00:00.000Z",
  });
  const markdown = renderMarkdown(report);
  assert.match(markdown, /0\/3 bestanden/);
  assert.match(markdown, /acceptance\.json#\/checks\/0/);
  assert.match(markdown, /surface\/dom\.html/);
  assert.match(markdown, /Nächster Schritt/);
  assert.match(markdown, /Lege surface\/storage\.json im Rebuild an\./);
});

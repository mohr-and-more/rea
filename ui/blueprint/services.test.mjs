import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import {
  captureScripts,
  hostOf,
  modelsInText,
  providerForHost,
  serviceInventory,
  sourceTexts,
} from "./services.mjs";

const completeCapture = {
  completeness: { status: "complete", missing_sections: [] },
  events: { retained: 3 },
};

test("a provider call is inventoried with its model and call site", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: completeCapture,
    requests: [
      {
        method: "POST",
        url: "https://api.openai.com/v1/chat/completions",
        status: 200,
        capture_pointer: "/events/items/1",
      },
    ],
    sources: [
      {
        path: "scripts/main.js",
        kind: "script",
        text: [
          "function ask() {",
          '  const endpoint = "https://api.openai.com/v1/chat/completions";',
          '  const body = { model: "gpt-4o" };',
          "  return fetch(endpoint, { body });",
          "}",
        ].join("\n"),
      },
    ],
    functions: [{ name: "ask", file: "scripts/main.js", line: 1 }],
  });
  const network = inventory.calls.find((call) => call.kind === "network");
  assert.equal(network.provider, "openai");
  assert.equal(network.assumed, false);
  assert.equal(network.ai, true);
  const source = inventory.calls.find((call) => call.kind === "source");
  assert.equal(source.file, "scripts/main.js");
  assert.equal(source.function, "ask");
  assert.equal(source.assumed, false);
  assert.ok(source.models.includes("gpt-4o"));
  const openai = inventory.providers.find(
    (provider) => provider.id === "openai",
  );
  assert.ok(openai.models.includes("gpt-4o"));
  assert.equal(inventory.absence.confirmed, false);
  assert.equal(inventory.absence.ai_calls, 2);
});

test("an unknown foreign host is an explicit assumed entry, never omitted", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: completeCapture,
    requests: [{ method: "POST", url: "https://ai.example.cloud/v1/chat" }],
    sources: [{ path: "scripts/app.js", kind: "script", text: "const x = 1;" }],
  });
  assert.equal(inventory.providers.length, 0);
  assert.equal(inventory.unknowns.length, 1);
  assert.equal(inventory.unknowns[0].host, "ai.example.cloud");
  assert.equal(inventory.calls[0].assumed, true);
  assert.equal(inventory.calls[0].ai, true);
  assert.equal(inventory.absence.confirmed, false);
});

test("a known gateway keeps its host but the model stays assumed", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: completeCapture,
    requests: [
      {
        method: "POST",
        url: "https://gateway.ai.cloudflare.com/v1/account/gateway/openai/chat/completions",
      },
    ],
    sources: [{ path: "scripts/app.js", kind: "script", text: "const x = 1;" }],
  });
  const call = inventory.calls[0];
  assert.equal(call.provider, "cloudflare-ai-gateway");
  assert.equal(call.assumed, true);
  assert.equal(call.ai, true);
  assert.equal(inventory.unknowns.length, 1);
  assert.match(inventory.unknowns[0].why, /Gateway/);
  assert.equal(inventory.absence.confirmed, false);
});

test("a non-AI service call is inventoried without pretending it is a model call", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: completeCapture,
    requests: [
      { method: "GET", url: "https://api.github.com/repos/morluto/rea" },
    ],
    sources: [{ path: "scripts/app.js", kind: "script", text: "const x = 1;" }],
  });
  const call = inventory.calls[0];
  assert.equal(call.provider, "github");
  assert.equal(call.ai, false);
  assert.equal(call.assumed, false);
  assert.equal(inventory.absence.ai_calls, 0);
  assert.equal(inventory.absence.service_calls, 1);
  assert.equal(inventory.absence.confirmed, true);
});

test("absence is only confirmed with a complete capture and a scanned source", () => {
  const confirmed = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: completeCapture,
    requests: [],
    sources: [{ path: "scripts/app.js", kind: "script", text: "const x = 1;" }],
  });
  assert.equal(confirmed.absence.confirmed, true);
  assert.match(confirmed.absence.why, /1 gescannte/);
  assert.match(
    confirmed.absence.why,
    /Begrenzte Negativaussage der Homepage-Aufnahme/,
  );
  assert.match(confirmed.absence.why, /kein vollständiger KI-Nachweis/);

  const incomplete = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: {
      completeness: { status: "incomplete", missing_sections: ["events"] },
      events: { retained: 3 },
    },
    requests: [],
    sources: [{ path: "scripts/app.js", kind: "script", text: "const x = 1;" }],
  });
  assert.equal(incomplete.absence.confirmed, false);
  assert.match(incomplete.absence.why, /incomplete/);

  const unscanned = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: completeCapture,
    requests: [],
    sources: [],
  });
  assert.equal(unscanned.absence.confirmed, false);
  assert.match(unscanned.absence.why, /keine Skript/);
});

test("an unassigned model string is an assumed gap, not a silent hit", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: completeCapture,
    requests: [],
    sources: [
      {
        path: "scripts/app.js",
        kind: "script",
        text: 'const body = { model: "house-model-7b" };',
      },
    ],
  });
  assert.equal(inventory.unknowns.length, 1);
  assert.equal(inventory.unknowns[0].model, "house-model-7b");
  assert.equal(inventory.calls[0].assumed, true);
  assert.equal(inventory.absence.confirmed, false);
});

test("captured DOM markup is not a script, but its inline script is", () => {
  const capture = {
    steps: [
      {
        artifacts: {
          dom: {
            value: {
              text: [
                "<!doctype html><html><body>",
                '<a href="https://wayou.github.io/t-rex-runner/">dinosaur page</a>',
                "<script>fetch('https://api.openai.com/v1/chat/completions')</script>",
                "</body></html>",
              ].join(""),
            },
          },
        },
      },
    ],
  };
  const sources = captureScripts(capture);
  assert.equal(
    sources.some((item) => item.text.includes("wayou.github.io")),
    false,
  );
  assert.equal(
    sources.some((item) => item.text.includes("api.openai.com")),
    true,
  );
});

test("model detection reads quoted values and model assignments, not prose", () => {
  assert.deepEqual(
    modelsInText('{"model":"gpt-4o-mini"}').map((item) => item.model),
    ["gpt-4o-mini"],
  );
  assert.deepEqual(
    modelsInText("The model is the user; no provider string here."),
    [],
  );
  assert.equal(providerForHost("api.openai.com").id, "openai");
  assert.equal(providerForHost("shop.test"), null);
  assert.equal(hostOf("https://API.OpenAI.com/v1?x=1"), "api.openai.com");
});

test("sourceTexts reads authored text, skips dependency and binary files", async () => {
  const root = await mkdtemp(join(tmpdir(), "rea-services-"));
  try {
    await mkdir(join(root, "nested"));
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "a.js"), "const a = 1;\n");
    await writeFile(join(root, "nested", "b.html"), "<p>b</p>\n");
    await writeFile(join(root, "node_modules", "x.js"), "ignored\n");
    await writeFile(join(root, "blob.bin"), Buffer.from([0, 1, 2]));
    const read = await sourceTexts(root, { prefix: "scripts", kind: "script" });
    assert.deepEqual(read.items.map((item) => item.path).sort(), [
      "scripts/a.js",
      "scripts/nested/b.html",
    ]);
    assert.equal(
      read.items.every((item) => item.kind === "script"),
      true,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("service evidence resolves a source path behind its package prefix", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: completeCapture,
    requests: [
      { method: "GET", url: "https://api.github.com/repos/morluto/rea" },
    ],
    sources: [
      {
        path: "source/web/project/_site/assets/main.js",
        kind: "script",
        text: "function load() {\n  return fetch('https://api.github.com/repos/morluto/rea');\n}",
      },
    ],
    functions: [
      {
        name: "load",
        file: "source/web/project/_site/assets/main.js",
        line: 1,
      },
    ],
    outbound: [
      {
        url: "https://api.github.com/repos/morluto/rea",
        file: "_site/assets/main.js",
        line: 2,
      },
    ],
  });
  const call = inventory.calls.find((item) => item.kind === "outbound");
  assert.equal(call.file, "_site/assets/main.js");
  assert.equal(call.function, "load");
  assert.match(call.snippet, /api\.github\.com/);
});

test("a same-origin chat proxy is an AI candidate and blocks absence", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: {
      ...completeCapture,
      events: {
        retained: 4,
        items: [
          {
            sequence: 1,
            kind: "request",
            transaction_id: "request-1",
            method: "POST",
            url: { url: "https://shop.test/api/chat" },
            resource_type: "fetch",
          },
          {
            sequence: 2,
            kind: "response",
            transaction_id: "request-1",
            status: 200,
            url: { url: "https://shop.test/api/chat" },
          },
          {
            sequence: 3,
            kind: "network-content",
            transaction_id: "request-1",
            phase: "request",
            body: {
              state: "captured",
              text: JSON.stringify({
                model: "gpt-4o-mini",
                messages: [{ role: "user", content: "Hallo" }],
              }),
            },
          },
          {
            sequence: 4,
            kind: "network-content",
            transaction_id: "request-1",
            phase: "response",
            body: {
              state: "captured",
              text: JSON.stringify({
                choices: [{ delta: { content: "Hallo!" } }],
              }),
            },
          },
        ],
      },
    },
    requests: [],
    sources: [{ path: "scripts/app.js", kind: "script", text: "const x = 1;" }],
  });
  const call = inventory.calls.find((item) => item.kind === "network");
  assert.ok(call);
  assert.equal(call.same_origin, true);
  assert.equal(call.ai, true);
  assert.ok(call.ai_signals.includes("endpoint-name"));
  assert.equal(inventory.absence.confirmed, false);
  assert.equal(inventory.absence.status, "falsified");
  assert.match(inventory.absence.why, /KI-/);
});

test("an AI payload in an ordinary response body is still inventoried", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: {
      ...completeCapture,
      events: {
        retained: 2,
        items: [
          {
            sequence: 1,
            kind: "request",
            transaction_id: "request-2",
            method: "POST",
            url: { url: "https://shop.test/gateway/run" },
            resource_type: "fetch",
          },
          {
            sequence: 2,
            kind: "network-content",
            transaction_id: "request-2",
            phase: "response",
            body: {
              state: "captured",
              text: JSON.stringify({
                model: "claude-sonnet-4-20250514",
                choices: [{ message: { content: "ok" } }],
              }),
            },
          },
        ],
      },
    },
    requests: [],
    sources: [{ path: "scripts/app.js", kind: "script", text: "const x = 1;" }],
  });
  const call = inventory.calls.find((item) => item.kind === "network");
  assert.equal(call.ai, true);
  assert.equal(call.same_origin, true);
  assert.ok(call.ai_signals.includes("ai-payload-fields"));
  assert.ok(call.models.includes("claude-sonnet-4-20250514"));
  assert.equal(inventory.absence.confirmed, false);
});

test("an SSE chunk and a WebSocket frame are AI candidates", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: {
      ...completeCapture,
      events: {
        retained: 4,
        items: [
          {
            sequence: 1,
            kind: "request",
            transaction_id: "stream-1",
            method: "POST",
            url: { url: "https://shop.test/api/stream" },
            resource_type: "fetch",
          },
          {
            sequence: 2,
            kind: "network-content",
            transaction_id: "stream-1",
            phase: "response",
            body: {
              state: "captured",
              text: 'data: {"choices":[{"delta":{"content":"Hallo"}}]}\n\n',
            },
          },
          {
            sequence: 3,
            kind: "websocket-opened",
            url: { url: "wss://shop.test/live" },
          },
          {
            sequence: 4,
            kind: "websocket-frame-received",
            url: { url: "wss://shop.test/live" },
            payload_text:
              '{"model":"gpt-4o","choices":[{"delta":{"content":"x"}}]}',
          },
        ],
      },
    },
    requests: [],
    sources: [{ path: "scripts/app.js", kind: "script", text: "const x = 1;" }],
  });
  assert.ok(
    inventory.calls.some(
      (call) =>
        call.kind === "network" && call.ai_signals.includes("ai-stream-frame"),
    ),
  );
  const frame = inventory.calls.find((call) => call.kind === "websocket");
  assert.ok(frame);
  assert.equal(frame.ai, true);
  assert.ok(frame.ai_signals.includes("websocket-frame"));
  assert.equal(inventory.absence.confirmed, false);
});

test("a hidden AI worker and dynamic import are AI candidates", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: {
      ...completeCapture,
      events: {
        retained: 1,
        items: [
          {
            sequence: 1,
            kind: "worker-created",
            url: { url: "https://shop.test/workers/chat.worker.js" },
          },
        ],
      },
    },
    requests: [],
    sources: [
      {
        path: "scripts/app.js",
        kind: "script",
        text: "const load = () => import('/chunks/chat-runtime.js');",
      },
    ],
  });
  assert.ok(inventory.calls.some((call) => call.kind === "worker" && call.ai));
  assert.ok(
    inventory.calls.some(
      (call) =>
        call.kind === "dynamic-import" &&
        call.ai_signals.includes("ai-asset-name"),
    ),
  );
  assert.equal(inventory.absence.confirmed, false);
  assert.equal(inventory.absence.status, "falsified");
});

test("incomplete route, action or source denominators force unknown", () => {
  for (const coverage of [
    { routes: { expected: 482, observed: 481, complete: false } },
    { actions: { expected: 20, observed: 19, complete: false } },
    { sources: { expected: 17, observed: 16, complete: false } },
  ]) {
    const inventory = serviceInventory({
      targetUrl: "https://shop.test/",
      capture: completeCapture,
      requests: [],
      sources: [
        { path: "scripts/app.js", kind: "script", text: "const x = 1;" },
      ],
      coverage,
    });
    assert.equal(inventory.absence.confirmed, false);
    assert.equal(inventory.absence.status, "unknown");
    assert.ok(inventory.absence.gaps.length > 0);
    assert.equal(inventory.absence.denominators.capture.complete, true);
    assert.ok(
      inventory.absence.unknowns.some(
        (item) => item.id === "server-side-provider-calls",
      ),
    );
  }
});

test("a fully covered negative case is observed-absent, never plain no AI", () => {
  const inventory = serviceInventory({
    targetUrl: "https://shop.test/",
    capture: completeCapture,
    requests: [],
    sources: [{ path: "scripts/app.js", kind: "script", text: "const x = 1;" }],
    coverage: {
      routes: { expected: 1, observed: 1, complete: true },
      actions: { expected: 0, observed: 0, complete: true },
      sources: { expected: 1, observed: 1, complete: true },
    },
  });
  assert.equal(inventory.absence.confirmed, true);
  assert.equal(inventory.absence.status, "observed-absent");
  assert.equal(
    inventory.absence.scope.statement,
    "begrenzte Negativaussage der Homepage-Aufnahme; kein vollständiger KI-Nachweis",
  );
  assert.equal(inventory.absence.scope.target, "https://shop.test/");
  assert.equal(inventory.absence.gaps.length, 0);
  assert.ok(
    inventory.absence.unknowns.some(
      (item) => item.id === "server-side-provider-calls",
    ),
  );
});

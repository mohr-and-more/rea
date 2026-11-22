import assert from "node:assert/strict";
import { test } from "vitest";
import { extractOutboundCalls, outboundMatchesRequest } from "./outbound.mjs";

const source = `const stars = await fetch("https://api.github.com/repos/example/repo");
const saved = await fetch("/api/orders", { method: "POST", body });
const socket = new WebSocket("wss://events.example.test/socket");
const request = new XMLHttpRequest();
request.open("PUT", "/api/orders/1");
navigator.sendBeacon("/api/telemetry", payload);
`;

test("literal fetches, XHR, sockets and beacons become outbound calls", () => {
  const calls = extractOutboundCalls("assets/main.js", source);
  assert.deepEqual(
    calls.map((call) => ({
      kind: call.kind,
      method: call.method,
      url: call.url,
      line: call.line,
    })),
    [
      {
        kind: "fetch",
        method: "GET",
        url: "https://api.github.com/repos/example/repo",
        line: 1,
      },
      {
        kind: "fetch",
        method: "POST",
        url: "/api/orders",
        line: 2,
      },
      {
        kind: "websocket",
        method: "GET",
        url: "wss://events.example.test/socket",
        line: 3,
      },
      { kind: "xhr", method: "PUT", url: "/api/orders/1", line: 5 },
      {
        kind: "beacon",
        method: "POST",
        url: "/api/telemetry",
        line: 6,
      },
    ],
  );
  assert.equal(calls[0].file, "assets/main.js");
});

test("a call explains only a request with its host, path and method", () => {
  const [github, orders] = extractOutboundCalls("assets/main.js", source);
  assert.equal(
    outboundMatchesRequest(github, {
      method: "GET",
      url: "https://api.github.com/repos/example/repo",
    }),
    true,
  );
  assert.equal(
    outboundMatchesRequest(github, {
      method: "GET",
      url: "https://api.github.com/repos/other/repo",
    }),
    false,
  );
  assert.equal(
    outboundMatchesRequest(github, {
      method: "POST",
      url: "https://api.github.com/repos/example/repo",
    }),
    false,
  );
  assert.equal(
    outboundMatchesRequest(orders, {
      method: "POST",
      url: "https://shop.test/api/orders?source=home",
    }),
    true,
  );
  assert.equal(
    outboundMatchesRequest(orders, {
      method: "GET",
      url: "https://shop.test/api/orders",
    }),
    false,
  );
});

test("relative and runtime-segment targets stay matchable", () => {
  const calls = extractOutboundCalls(
    "assets/notes.js",
    'fetch("./notes.json"); fetch(`/api/items/${id}/comments`);',
  );
  assert.equal(
    outboundMatchesRequest(calls[0], {
      method: "GET",
      url: "https://app.test/notes/notes.json",
    }),
    true,
  );
  assert.equal(
    outboundMatchesRequest(calls[1], {
      method: "GET",
      url: "https://app.test/api/items/42/comments",
    }),
    true,
  );
  assert.equal(
    outboundMatchesRequest(calls[1], {
      method: "GET",
      url: "https://app.test/api/items/42",
    }),
    false,
  );
});

test("a module-relative URL fetch is extracted and matched", () => {
  const calls = extractOutboundCalls(
    "assets/demo.js",
    'const response = await fetch(new URL("../showcase/demo/vectors.json", import.meta.url));',
  );
  assert.deepEqual(
    calls.map((call) => ({
      kind: call.kind,
      method: call.method,
      url: call.url,
      file: call.file,
      line: call.line,
    })),
    [
      {
        kind: "fetch",
        method: "GET",
        url: "../showcase/demo/vectors.json",
        file: "assets/demo.js",
        line: 1,
      },
    ],
  );
  assert.equal(
    outboundMatchesRequest(calls[0], {
      method: "GET",
      url: "https://rea.tools/showcase/demo/vectors.json",
    }),
    true,
  );
  assert.equal(
    outboundMatchesRequest(calls[0], {
      method: "GET",
      url: "https://rea.tools/showcase/other/vectors.json",
    }),
    false,
  );
});

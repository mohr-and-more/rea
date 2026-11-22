import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "vitest";
import { probeWorkerNegotiation } from "./worker-negotiation.mjs";

const MARKDOWN_HEADERS = {
  vary: "Accept",
  link: '</index.md>; rel="alternate"; type="text/markdown"',
  etag: '"test-etag"',
  "content-type": "text/markdown; charset=utf-8",
};

async function startFixture() {
  const server = createServer((request, response) => {
    const accept = String(request.headers.accept || "");
    const path = new URL(request.url, "http://fixture.test").pathname;
    if (request.method === "HEAD") {
      response.writeHead(200, MARKDOWN_HEADERS);
      response.end();
      return;
    }
    if (path === "/index.html") {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
      });
      response.end("<h1>Fallback</h1>");
      return;
    }
    if (path !== "/") {
      response.writeHead(404);
      response.end();
      return;
    }
    if (request.headers["if-none-match"] === '"test-etag"') {
      response.writeHead(304, MARKDOWN_HEADERS);
      response.end();
      return;
    }
    if (request.headers.range) {
      response.writeHead(200, MARKDOWN_HEADERS);
      response.end("# Test\n");
      return;
    }
    const markdown =
      accept.includes("text/markdown") && !accept.includes("text/html");
    if (markdown) {
      response.writeHead(200, MARKDOWN_HEADERS);
      response.end("# Test\n");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<h1>Test</h1>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("the probe records markdown, HTML, 304 and range responses", async () => {
  const fixture = await startFixture();
  try {
    const result = await probeWorkerNegotiation({
      origin: fixture.origin,
      timeoutMs: 2000,
    });
    assert.equal(result.complete, true);
    assert.deepEqual(result.missing, []);
    assert.equal(result.etag, '"test-etag"');
    assert.equal(result.checks.length, 8);
    const byId = new Map(result.checks.map((check) => [check.id, check]));
    assert.equal(byId.get("markdown-get").status, 200);
    assert.equal(
      byId.get("markdown-get").contentType,
      "text/markdown; charset=utf-8",
    );
    assert.equal(byId.get("html-get").contentType, "text/html; charset=utf-8");
    assert.equal(byId.get("not-modified").status, 304);
    assert.equal(byId.get("range").status, 200);
    assert.equal(byId.get("range").contentRange, "");
    assert.equal(
      byId.get("html-fallback").contentType,
      "text/html; charset=utf-8",
    );
    assert.equal(byId.get("markdown-head").bytes, 0);
    assert.notEqual(
      byId.get("markdown-get").bodySha256,
      byId.get("markdown-head").bodySha256,
    );
  } finally {
    await fixture.close();
  }
});

test("a timeout keeps every check as a named missing item", async () => {
  const failing = async () => {
    const error = new Error("the request timed out");
    error.name = "TimeoutError";
    throw error;
  };
  const result = await probeWorkerNegotiation({
    origin: "https://example.test",
    fetchImpl: failing,
    timeoutMs: 10,
  });
  assert.equal(result.complete, false);
  assert.equal(result.missing.length, 8);
  assert.equal(
    result.checks.every((check) => check.error === "timeout"),
    true,
  );
});

test("a partial response is not silently treated as complete", async () => {
  const partial = async () => new Response("", { status: 500 });
  const result = await probeWorkerNegotiation({
    origin: "https://example.test",
    fetchImpl: partial,
    timeoutMs: 10,
  });
  assert.equal(result.complete, false);
  assert.ok(result.missing.includes("markdown-get"));
  assert.ok(result.missing.includes("html-fallback"));
});

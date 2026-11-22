import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "vitest";
import { routeTargets, sweepRoutes } from "./blueprint-route-sweep.mjs";

function startFixture() {
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://fixture.test").pathname;
    if (path === "/b") {
      response.writeHead(500, { "content-type": "text/html" });
      response.end(
        '<!doctype html><html lang="de"><head><title>Fehler</title></head><body><h1>Fehler</h1></body></html>',
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(
      `<!doctype html><html lang="de"><head><title>${path === "/a" ? "A" : "Start"}</title></head><body><h1>${path === "/a" ? "A" : "Start"}</h1></body></html>`,
    );
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}

test("the sweep renders every route and keeps a 500 as a named failure", async () => {
  const { server, port } = await startFixture();
  try {
    const result = await sweepRoutes({
      base: `http://127.0.0.1:${port}`,
      routes: [{ path: "/" }, { path: "/a" }, { path: "/b" }],
      concurrency: 2,
      settleMs: 25,
      timeoutMs: 15000,
    });
    assert.equal(result.summary.total, 3);
    assert.equal(result.summary.ok, 2);
    assert.equal(result.summary.failed, 1);
    for (const route of result.routes) {
      assert.equal(
        Boolean(route.dom_sha256) || Boolean(route.error),
        true,
        route.path,
      );
    }
    const failed = result.routes.find((route) => route.path === "/b");
    assert.equal(failed.status, 500);
    assert.match(failed.error, /500/);
    assert.match(failed.dom_sha256, /^[0-9a-f]{64}$/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}, 60000);

test("routeTargets rebases every path and ignores stale absolute URLs", () => {
  const targets = routeTargets(
    {
      routes: [
        { path: "/", url: "https://live.test/" },
        { path: "blog/", url: "https://live.test/blog/" },
      ],
    },
    "http://127.0.0.1:8901",
  );
  assert.deepEqual(targets, [
    { path: "/", url: "http://127.0.0.1:8901/" },
    { path: "/blog/", url: "http://127.0.0.1:8901/blog/" },
  ]);
});

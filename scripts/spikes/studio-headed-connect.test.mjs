import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import { basename, join } from "node:path";
import test from "node:test";

import {
  resolveStudioBrowser,
  runStudioHeadedConnectSpike,
} from "./studio-headed-connect.mjs";

const COOKIE_SECRET = "rea-spike-headed-cookie-7f3c1a9d";
const SESSION_SECRET = "rea-spike-headed-session-2b8e4f6a";
const INDEXED_SECRET = "rea-spike-headed-indexed-9d5c3e1b";
const SECRET_VALUES = [COOKIE_SECRET, SESSION_SECRET, INDEXED_SECRET];

const loginPage = [
  "<!doctype html>",
  '<html><body><button id="login">Anmelden</button><script>',
  'document.getElementById("login").addEventListener("click", async () => {',
  '  const response = await fetch("/api/login", { method: "POST" });',
  "  const payload = await response.json();",
  '  sessionStorage.setItem("studio_token", payload.token);',
  "  await new Promise((resolve, reject) => {",
  '    const request = indexedDB.open("studio-login", 1);',
  "    request.onupgradeneeded = () => {",
  '      if (!request.result.objectStoreNames.contains("tokens"))',
  '        request.result.createObjectStore("tokens");',
  "    };",
  "    request.onerror = () => reject(request.error);",
  "    request.onsuccess = () => {",
  "      const db = request.result;",
  '      const tx = db.transaction("tokens", "readwrite");',
  '      tx.objectStore("tokens").put(payload.idb, "token");',
  "      tx.oncomplete = () => { db.close(); resolve(); };",
  "      tx.onerror = () => reject(tx.error);",
  "    };",
  "  });",
  '  location.assign("/app");',
  "});",
  "</script></body></html>",
].join("\n");

const appPage = [
  "<!doctype html>",
  '<html><body><h1 id="app-ready" hidden>App bereit</h1><pre id="state"></pre>',
  "<script>",
  "(async () => {",
  '  const session = sessionStorage.getItem("studio_token") || "";',
  "  const indexed = await new Promise((resolve, reject) => {",
  '    const request = indexedDB.open("studio-login", 1);',
  "    request.onerror = () => reject(request.error);",
  "    request.onsuccess = () => {",
  "      const db = request.result;",
  '      const tx = db.transaction("tokens", "readonly");',
  '      const get = tx.objectStore("tokens").get("token");',
  "      get.onsuccess = () => {",
  '        const value = get.result || "";',
  "        db.close();",
  "        resolve(value);",
  "      };",
  "      get.onerror = () => { db.close(); reject(get.error); };",
  "    };",
  "  });",
  '  document.getElementById("state").textContent = "session=" + session + "\\nidb=" + indexed;',
  '  document.getElementById("app-ready").hidden = false;',
  "})().catch(() => {",
  '  document.getElementById("state").textContent = "error";',
  "});",
  "</script></body></html>",
].join("\n");

const temporaryRoot = async () => {
  const cache = join(process.cwd(), ".cache");
  await mkdir(cache, { recursive: true });
  return mkdtemp(join(cache, "studio-headed-connect-test-"));
};

const startFixture = async () => {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/login") {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(loginPage);
      return;
    }
    if (pathname === "/api/login" && request.method === "POST") {
      const body = JSON.stringify({
        token: SESSION_SECRET,
        idb: INDEXED_SECRET,
      });
      response.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "set-cookie": `studio_session=${COOKIE_SECRET}; Path=/; HttpOnly; SameSite=Lax`,
        "content-length": Buffer.byteLength(body),
      });
      response.end(body);
      return;
    }
    if (pathname === "/app") {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(appPage);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    loginUrl: `${origin}/login`,
    appUrl: `${origin}/app`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
};

const createManagedBrowserLayout = async (root, executable) => {
  const managedRoot = join(root, "managed", "browsers");
  const version = join(managedRoot, "chromium-9999", "chrome-linux64");
  await mkdir(version, { recursive: true });
  const managedExecutable = join(version, "chrome");
  await symlink(executable, managedExecutable);
  return { managedRoot, managedExecutable };
};

test(
  "headed login and connect capture share one context without a screenshot",
  { timeout: 90_000 },
  async () => {
    const root = await temporaryRoot();
    const fixture = await startFixture();
    let report;
    try {
      const fallback = await resolveStudioBrowser();
      const managed = await createManagedBrowserLayout(root, fallback.path);
      report = await runStudioHeadedConnectSpike({
        loginUrl: fixture.loginUrl,
        appUrl: fixture.appUrl,
        outputDirectory: join(root, "out"),
        cookieSecret: COOKIE_SECRET,
        sessionSecret: SESSION_SECRET,
        indexedSecret: INDEXED_SECRET,
        managedBrowsersDirectory: managed.managedRoot,
        noSandbox: true,
        baseEnvironment: process.env,
      });

      assert.equal(report.browser.managed, true);
      assert.equal(report.browser.source, "managed");
      assert.equal(report.browser.headed, true);
      assert.equal(report.browser.headless_flag_absent, true);
      assert.equal(report.browser.display_present, true);
      assert.equal(report.browser.executable, managed.managedExecutable);
      assert.equal(typeof report.browser.target_id, "string");

      assert.equal(report.login.cookie.http_only, true);
      assert.equal(report.login.cookie.same_site, "Lax");
      assert.equal(report.login.session_storage, true);
      assert.equal(report.login.indexed_db, true);

      assert.equal(report.capture.exit_code, 0);
      assert.equal(report.capture.signal, null);
      assert.equal(report.capture.mode, "connect");
      assert.equal(report.capture.process_ownership, "external");
      assert.equal(report.capture.cleanup, "disconnected-external");

      assert.equal(report.screenshot.state, "missing");
      assert.equal(report.screenshot.withheld, true);
      assert.equal(report.screenshot.has_value, false);
      assert.match(report.screenshot.reason, /withheld/u);
      assert.equal(report.storage.indexed_db_in_scenario_evidence, false);

      assert.deepEqual(report.same_context, {
        target_id_preserved: true,
        target_url_preserved: true,
        browser_alive_after_capture: true,
        page_open_after_capture: true,
        control_connection_alive: true,
        reconnected: false,
        cookie_present_after_capture: true,
        session_storage_present_after_capture: true,
        indexed_db_present_after_capture: true,
        values_preserved: true,
      });
      assert.equal(report.scan.clean, true);
      assert.deepEqual(report.cleanup, {
        ok: true,
        browser_exited: true,
        endpoint_closed: true,
        profile_removed: true,
        browser_close_error: false,
      });

      const scenarioText = await readFile(report.artifacts.scenario, "utf8");
      const scenario = JSON.parse(scenarioText);
      assert.equal(scenario.browser.mode, "connect");
      assert.deepEqual(scenario.storage, {
        cookies: [],
        local_storage: [],
        session_storage: [],
      });
      assert.deepEqual(
        scenario.secrets.map(({ secret_id }) => secret_id),
        ["headed-cookie", "headed-session", "headed-indexed"],
      );
      assert.ok(scenario.capture.at_end.includes("screenshot"));

      const evidenceText = await readFile(report.artifacts.evidence, "utf8");
      const evidence = JSON.parse(evidenceText);
      const capture = evidence.normalized_result;
      assert.equal(capture.browser.mode, "connect");
      assert.equal(capture.browser.process_ownership, "external");
      assert.equal(capture.browser.cleanup, "disconnected-external");
      assert.deepEqual([...capture.scenario.secret_references].sort(), [
        "headed-cookie",
        "headed-indexed",
        "headed-session",
      ]);

      const artifacts = capture.steps.at(-1).artifacts;
      const cookie = artifacts.storage.value.cookies.find(
        ({ name }) => name === "studio_session",
      );
      assert.equal(cookie.value_state, "redacted-secret");
      assert.equal(cookie.value_sha256, null);
      assert.equal(cookie.http_only, true);
      assert.equal(cookie.same_site, "Lax");
      const session = artifacts.storage.value.session_storage.find(
        ({ name }) => name === "studio_token",
      );
      assert.equal(session.value_state, "redacted-secret");
      assert.equal(session.value_sha256, null);
      assert.equal(artifacts.screenshot.state, "missing");
      assert.equal("value" in artifacts.screenshot, false);
      assert.match(artifacts.screenshot.reason, /withheld/u);
      assert.ok(artifacts.dom.value.text.includes("[REDACTED:headed-session]"));
      assert.ok(artifacts.dom.value.text.includes("[REDACTED:headed-indexed]"));
      assert.ok(!evidenceText.includes("data_base64"));

      const stdout = await readFile(report.artifacts.stdout_log, "utf8");
      assert.ok(stdout === evidenceText, "capture.json differs from stdout");
      const artifactPaths = [
        report.artifacts.scenario,
        report.artifacts.evidence,
        report.artifacts.stdout_log,
        report.artifacts.stderr_log,
      ];
      for (const path of artifactPaths) {
        const text = await readFile(path, "utf8");
        for (const value of SECRET_VALUES)
          assert.ok(
            !text.includes(value),
            `${basename(path)} contains a session value`,
          );
      }

      const outputFiles = (
        await readdir(report.artifacts.output_directory)
      ).sort();
      assert.deepEqual(outputFiles, [
        "capture.json",
        "capture.stderr.log",
        "capture.stdout.log",
        "scenario.json",
      ]);
      assert.equal(
        outputFiles.some((name) => /\.(?:png|jpe?g|webp)$/iu.test(name)),
        false,
      );

      assert.equal(process.env.REA_SPIKE_HEADED_COOKIE, undefined);
      assert.equal(process.env.REA_SPIKE_HEADED_SESSION, undefined);
      assert.equal(process.env.REA_SPIKE_HEADED_INDEXED, undefined);
      for (const value of SECRET_VALUES)
        assert.ok(
          !Object.values(process.env).includes(value),
          "the parent environment contains a session value",
        );
    } finally {
      await fixture.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

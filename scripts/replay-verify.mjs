#!/usr/bin/env node
/**
 * Standalone package replay/live check.
 *
 * This file travels in the blueprint as `audit/scripts/replay-verify.mjs`.
 * It reads only the unpacked package, never the REA repository. Its default is
 * an offline transcript run: package integrity, the packaged capture
 * scenario/raw capture, the packaged route sweep and the acceptance checks that
 * can be answered from the packaged transcript, DOM and source bytes. That run
 * needs no browser, no network and no Playwright.
 *
 * A newly rendered rebuild and a fresh live capture are separate, opt-in checks:
 *
 *   node audit/scripts/replay-verify.mjs <package>
 *   node audit/scripts/replay-verify.mjs <package> \
 *     --rebuild <built-site> --route-sweep <json>
 *   node audit/scripts/replay-verify.mjs <package> --live <url>
 *
 * Only `--rebuild` and `--live` load `playwright-core` and Chromium. Exit code 0
 * means every requested check passed. The receipt is written even when a check
 * fails.
 */

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import {
  cp,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { runFidelity } from "../ui/blueprint/fidelity.mjs";
import { verifyPackageDir } from "../ui/blueprint/package-verify.mjs";
import { serviceInventory } from "../ui/blueprint/services.mjs";

const SCHEMA = "rea.blueprint.replay-receipt";
const SCHEMA_VERSION = 1;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function chromiumPath(playwright, explicit) {
  return [
    explicit,
    process.env.REA_CHROMIUM_PATH,
    process.env.CHROMIUM_PATH,
    "/snap/bin/chromium",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    playwright.chromium.executablePath(),
  ].find((candidate) => candidate && existsSync(candidate));
}

function option(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value) throw new Error(`${name} braucht einen Wert`);
  return value;
}

function normalizePath(value) {
  try {
    return new URL(String(value), "https://target.invalid").pathname;
  } catch {
    return String(value || "");
  }
}

function normalizedDom(html) {
  return (
    String(html || "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style|template|svg)\b[\s\S]*?<\/\1>/gi, "")
      .replace(/<[^>]+>/g, (tag) => {
        const match = /^<\s*(\/?)\s*([a-zA-Z0-9:-]+)/.exec(tag);
        return match ? `<${match[1]}${match[2].toLowerCase()}>` : "";
      })
      .replace(/\s+/g, " ")
      // Counters fed by third-party APIs (for example a GitHub star count) are
      // not part of the rebuilt interface. Structural fidelity is compared, the
      // volatile numeric value is not.
      .replace(/\b\d{1,3}(?:,\d{3})+\b|\b\d{4,}\b/g, "#")
      .trim()
  );
}

function normalizeStorage(value) {
  const normal = {
    cookies: {},
    local_storage: {},
    session_storage: {},
  };
  for (const cookie of Array.isArray(value?.cookies) ? value.cookies : []) {
    if (!cookie?.name) continue;
    normal.cookies[cookie.name] = sha256(String(cookie.value ?? ""));
  }
  for (const name of ["local_storage", "session_storage"]) {
    const entries = Array.isArray(value?.[name])
      ? value[name]
      : Object.entries(value?.[name] ?? {}).map(([key, entry]) => ({
          name: key,
          value: entry?.value ?? entry,
        }));
    for (const entry of entries) {
      if (!entry?.name) continue;
      normal[name][entry.name] =
        entry.value_sha256 ?? sha256(String(entry.value ?? ""));
    }
  }
  return normal;
}

function normalizedNetwork(transactions, targetUrl) {
  const targetHost = (() => {
    try {
      return new URL(targetUrl).host;
    } catch {
      return null;
    }
  })();
  return transactions
    .filter((entry) => entry?.url)
    .map((entry) => {
      const sameOrigin = (() => {
        try {
          return new URL(entry.url).host === targetHost;
        } catch {
          return false;
        }
      })();
      return {
        method: String(entry.method || "GET").toUpperCase(),
        path: normalizePath(entry.url),
        // Third-party status codes depend on rate limits and availability; the
        // replay proves that the captured endpoint is still called. Same-origin
        // status stays part of the comparison.
        status:
          sameOrigin && Number.isInteger(entry.status) ? entry.status : null,
        same_origin: sameOrigin,
      };
    })
    .sort((left, right) =>
      `${left.method} ${left.path} ${left.status}`.localeCompare(
        `${right.method} ${right.path} ${right.status}`,
      ),
    );
}

function rawTransactions(normalized) {
  const transactions = new Map();
  for (const event of Array.isArray(normalized?.events?.items)
    ? normalized.events.items
    : []) {
    if (!event?.transaction_id) continue;
    let entry = transactions.get(event.transaction_id);
    if (!entry) {
      entry = { method: "GET", url: null, status: null };
      transactions.set(event.transaction_id, entry);
    }
    if (event.url) entry.url = event.url.url || event.url;
    if (event.method) entry.method = event.method;
    if (Number.isInteger(event.status)) entry.status = event.status;
  }
  return [...transactions.values()].filter((entry) => entry.url);
}

function compareNetwork(expected, actual) {
  const key = (entry) =>
    `${entry.method} ${entry.path}${entry.status === null ? "" : ` ${entry.status}`}`;
  const expectedKeys = new Set(expected.map(key));
  const actualKeys = new Set(actual.map(key));
  const missing = expected.filter((entry) => !actualKeys.has(key(entry)));
  const extra = actual.filter((entry) => !expectedKeys.has(key(entry)));
  return { missing, extra, pass: missing.length === 0 };
}

function scenarioLocator(page, locator) {
  if (!locator || typeof locator !== "object") {
    throw new Error("Szenario-Aktion ohne Locator");
  }
  if (locator.kind === "css") return page.locator(locator.selector);
  if (locator.kind === "test_id")
    return page.locator(`[data-testid="${locator.value}"]`);
  if (locator.kind === "role")
    return page.getByRole(locator.role, { name: locator.name, exact: true });
  throw new Error(`Unbekannter Locator: ${locator.kind}`);
}

async function liveCapture(scenario) {
  let playwright;
  try {
    playwright = await import("playwright-core");
  } catch {
    throw new Error(
      "Live-Modus braucht `playwright-core` (npm i playwright-core) und einen Chromium-Pfad im Szenario.",
    );
  }
  const executablePath = chromiumPath(
    playwright,
    scenario.browser?.executable_path,
  );
  const browser = await playwright.chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: scenario.browser?.headless !== false,
  });
  const context = await browser.newContext({
    viewport: scenario.environment?.viewport ?? {
      width: 1280,
      height: 900,
    },
    locale: scenario.environment?.locale ?? "de-DE",
    timezoneId: scenario.environment?.timezone ?? "Europe/Berlin",
    reducedMotion: "reduce",
    serviceWorkers:
      scenario.environment?.service_workers === "allow" ? "allow" : "block",
  });
  const page = await context.newPage();
  const transactions = [];
  const byUrl = new Map();
  const frames = [];
  const workers = [];
  page.on("request", (request) => {
    transactions.push({
      method: request.method(),
      url: request.url(),
      status: null,
      request_body: request.postData() ?? null,
    });
  });
  page.on("response", async (response) => {
    const entry = [...transactions]
      .reverse()
      .find((item) => item.url === response.url() && item.status === null);
    if (!entry) return;
    entry.status = response.status();
    entry.response_headers = await response.allHeaders().catch(() => ({}));
    entry.content_type = entry.response_headers["content-type"] || "";
    try {
      const body = await response.body();
      entry.response_body = body.toString("utf8");
      byUrl.set(response.url(), entry.response_body);
    } catch {
      entry.response_body = null;
    }
  });
  page.on("websocket", (socket) => {
    socket.on("framesent", (event) =>
      frames.push({
        url: socket.url(),
        direction: "sent",
        payload_text: String(event.payload ?? ""),
      }),
    );
    socket.on("framereceived", (event) =>
      frames.push({
        url: socket.url(),
        direction: "received",
        payload_text: String(event.payload ?? ""),
      }),
    );
  });
  page.on("worker", (worker) => workers.push(worker.url()));

  const start = scenario.start_url?.url;
  await page.goto(start, { waitUntil: "load", timeout: 45000 });
  for (const action of scenario.actions || []) {
    if (action.action === "wait_for_timeout") {
      await page.waitForTimeout(action.duration_ms);
    } else if (action.action === "goto") {
      await page.goto(action.destination?.url, {
        waitUntil: action.wait_until || "load",
        timeout: 45000,
      });
    } else if (action.action === "click") {
      const target = scenarioLocator(page, action.locator);
      await target.click({ button: action.button || "left" });
    } else if (action.action === "fill") {
      const target = scenarioLocator(page, action.locator);
      const value = action.value?.value ?? action.value?.text ?? "";
      await target.fill(String(value));
    } else if (action.action === "press") {
      const target = scenarioLocator(page, action.locator);
      await target.press(action.key);
    } else if (action.action === "check" || action.action === "uncheck") {
      const target = scenarioLocator(page, action.locator);
      await target[action.action]();
    } else if (action.action === "wait_for") {
      const target = scenarioLocator(page, action.locator);
      await target.waitFor({ state: action.state || "visible" });
    } else {
      throw new Error(`Nicht unterstützte Live-Aktion: ${action.action}`);
    }
  }
  await page.waitForTimeout(1000);
  const dom = await page.content();
  const storage = await page.evaluate(() => ({
    local_storage: Object.fromEntries(
      Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)]),
    ),
    session_storage: Object.fromEntries(
      Object.keys(sessionStorage).map((key) => [
        key,
        sessionStorage.getItem(key),
      ]),
    ),
  }));
  storage.cookies = await context.cookies();
  const finalUrl = page.url();
  await browser.close();
  return {
    url: finalUrl,
    dom,
    dom_sha256: sha256(normalizedDom(dom)),
    storage: normalizeStorage(storage),
    transactions,
    frames,
    workers,
    response_bodies: Object.fromEntries(byUrl),
  };
}

async function checkPackage(root) {
  const report = await verifyPackageDir(root);
  return {
    id: "package.integrity",
    pass: report.ok === true,
    detail: {
      files: report.files.length,
      references: report.references,
      claims: report.claims,
      violations: report.violations.slice(0, 20),
    },
  };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Renders a static rebuild so dynamic controls are compared after JavaScript ran. */
async function renderedRebuildDom(rebuild) {
  let playwright;
  try {
    playwright = await import("playwright-core");
  } catch {
    throw new Error(
      "Der Rebuild wird im Browser geprüft; dafür `playwright-core` installieren.",
    );
  }
  const root = resolve(rebuild);
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(
        new URL(request.url || "/", "http://127.0.0.1").pathname,
      );
      let file = resolve(root, `.${pathname}`);
      if (!file.startsWith(`${root}/`) && file !== root)
        throw new Error("outside");
      if ((await stat(file).catch(() => null))?.isDirectory()) {
        file = join(file, "index.html");
      }
      const body = await readFile(file);
      response.writeHead(200, {
        "content-type":
          MIME[file.slice(file.lastIndexOf(".")).toLowerCase()] ??
          "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
    }
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const executablePath = chromiumPath(playwright);
  const browser = await playwright.chromium.launch(
    executablePath ? { executablePath } : {},
  );
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
      colorScheme: "light",
    });
    await page.goto(`${origin}/`, { waitUntil: "networkidle", timeout: 30000 });
    await page.waitForTimeout(500);
    return await page.content();
  } finally {
    await browser.close().catch(() => {});
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

async function safeCheck(id, work) {
  try {
    return await work();
  } catch (error) {
    return {
      id,
      pass: false,
      detail: { problems: [error?.message ?? String(error)] },
    };
  }
}

async function checkCapture(root) {
  const problems = [];
  const raw = JSON.parse(
    await readFile(join(root, "capture/raw-capture.json"), "utf8"),
  );
  const scenario = JSON.parse(
    await readFile(join(root, "capture/scenario.json"), "utf8"),
  );
  const provenance = JSON.parse(
    await readFile(join(root, "capture/provenance.json"), "utf8"),
  );
  const normalized = raw.normalized_result || raw;
  const completeness = normalized.completeness || raw.completeness;
  const scenarioSha = raw.parameters?.scenario_sha256 ?? null;
  if (!completeness || completeness.status !== "complete") {
    problems.push("Rohaufnahme meldet keine vollständige Aufnahme.");
  }
  if (scenarioSha && provenance.scenario_sha256 !== scenarioSha) {
    problems.push(
      "Provenienz und Rohaufnahme nennen verschiedene Szenario-Hashes.",
    );
  }
  const expectedActions = Array.isArray(scenario.actions)
    ? scenario.actions.length
    : 0;
  const capturedActions = Math.max(
    0,
    (Array.isArray(normalized.steps) ? normalized.steps.length : 0) - 1,
  );
  if (capturedActions !== expectedActions) {
    problems.push(
      `Szenario nennt ${expectedActions} Aktionen, die Rohaufnahme belegt ${capturedActions}.`,
    );
  }
  const rawSha = sha256(await readFile(join(root, "capture/raw-capture.json")));
  if (
    provenance.raw_capture_sha256 &&
    provenance.raw_capture_sha256 !== rawSha
  ) {
    problems.push("Provenienz-Hash der Rohaufnahme stimmt nicht.");
  }
  return {
    id: "capture.raw",
    pass: problems.length === 0,
    detail: {
      problems,
      scenario_sha256: scenarioSha,
      actions: expectedActions,
      captured_actions: capturedActions,
      captured_at: provenance.captured_at,
      target_url: provenance.target_url,
      browser: provenance.browser,
    },
  };
}

async function checkRouteSweep(root, sweepPath) {
  const problems = [];
  if (!sweepPath || !existsSync(sweepPath)) {
    return {
      id: "route-sweep.complete",
      pass: false,
      detail: {
        problems: [
          "--route-sweep fehlt und evidence/route-sweep.json ist nicht im Paket; die Routenabdeckung ist nicht prüfbar.",
        ],
      },
    };
  }
  const sweep = JSON.parse(await readFile(sweepPath, "utf8"));
  const routes = JSON.parse(
    await readFile(join(root, "surface/site-routes.json"), "utf8"),
  );
  const expected = new Set(
    (Array.isArray(routes.routes) ? routes.routes : []).map(
      (route) => route.path,
    ),
  );
  const observed = new Map(
    (Array.isArray(sweep.routes) ? sweep.routes : []).map((route) => [
      route.path,
      route,
    ]),
  );
  for (const path of expected) {
    const entry = observed.get(path);
    if (!entry) problems.push(`Route fehlt im Sweep: ${path}`);
    else if (entry.error || entry.status !== 200 || !entry.dom_sha256) {
      problems.push(
        `Route nicht gerendert: ${path} (${entry.error || entry.status})`,
      );
    }
  }
  for (const path of observed.keys()) {
    if (!expected.has(path))
      problems.push(`Sweep enthält unbekannte Route: ${path}`);
  }
  return {
    id: "route-sweep.complete",
    pass: expected.size > 0 && problems.length === 0,
    detail: {
      expected: expected.size,
      observed: observed.size,
      summary: sweep.summary ?? null,
      problems: problems.slice(0, 30),
    },
  };
}

/**
 * Runs the packaged acceptance checks against packaged evidence, not a new
 * browser observation. HTTP checks are answered from the captured transcript;
 * DOM checks read the captured surface; source checks read the packaged source.
 * This is the part of fidelity that an external agent can reproduce offline.
 */
async function checkTranscriptAcceptance(root) {
  const report = await runFidelity({
    package: root,
    rebuild: root,
    scope: {
      basis: "paketinterne Transkript-, DOM- und Quellbytes",
      original_accessible: false,
      proves:
        "Die ausgelieferten Belege bestehen die aus dem Transkript ausführbaren Abnahmekriterien ohne Netzwerk und ohne Browser.",
      does_not_prove: [
        "Keine frische Live-Aufnahme und kein aktueller Zielzustand.",
        "Kein neu gerenderter Browser-Rebuild.",
        "Keine serverseitigen Provider-Aufrufe hinter Proxy, Worker oder Backend.",
      ],
    },
  });
  return {
    id: "transcript.acceptance",
    pass: report.verdict === "pass",
    detail: {
      verdict: report.verdict,
      summary: report.summary,
      criteria: report.criteria.length,
      problems: report.criteria
        .filter((verdict) => verdict.status !== "passed")
        .slice(0, 20),
    },
  };
}

async function checkRebuild(root, rebuild, sweepPath) {
  const work = await mkdtemp(join(tmpdir(), "rea-replay-rebuild-"));
  try {
    for (const directory of ["evidence", "surface", "source/web/assets"]) {
      const source = join(root, directory);
      if (existsSync(source)) {
        await cp(source, join(work, directory), { recursive: true });
      }
    }
    const siteIndex = join(rebuild, "index.html");
    if (!existsSync(siteIndex)) {
      return {
        id: "rebuild.fidelity",
        pass: false,
        detail: { problems: [`Rebuild enthält kein index.html: ${siteIndex}`] },
      };
    }
    const renderedDom = await renderedRebuildDom(rebuild);
    await writeFile(join(work, "surface", "dom.html"), renderedDom, "utf8");
    await mkdir(join(work, "evidence"), { recursive: true });
    await copyFile(
      sweepPath,
      join(work, "evidence", "rebuild-route-sweep.json"),
    );
    const report = await runFidelity({
      package: root,
      rebuild: work,
      scope: {
        basis: "replay-verify",
        original_accessible: true,
        proves:
          "Der Rebuild erfüllt die mitgelieferten Abnahmekriterien und den vollständigen Route-Sweep.",
        does_not_prove: [
          "Der Bericht belegt keine byteweise Gleichheit.",
          "Der Bericht belegt keinen serverseitigen Provider-Aufruf.",
        ],
      },
    });
    return {
      id: "rebuild.fidelity",
      pass: report.verdict === "pass",
      detail: {
        verdict: report.verdict,
        summary: report.summary,
        problems: report.criteria
          .filter((verdict) => verdict.status !== "passed")
          .slice(0, 20),
      },
    };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

function serviceSummary(inventory) {
  const calls = (inventory.calls || []).filter(
    (call) => call.kind === "network" || call.kind === "websocket",
  );
  return {
    providers: [
      ...new Set(calls.map((call) => call.provider || call.host || "?")),
    ].sort(),
    calls: calls
      .map(
        (call) =>
          `${call.kind}:${call.provider || call.host || "?"}:${call.method || ""}:${normalizePath(call.url || "")}`,
      )
      .sort(),
    ai: calls
      .filter((call) => (call.ai_signals || []).length > 0)
      .map((call) => ({
        provider: call.provider || call.host || null,
        models: call.models || [],
        endpoint: `${call.method || ""}:${normalizePath(call.url || "")}`,
        signals: [
          ...(Array.isArray(call.ai_signals) ? call.ai_signals : []),
        ].sort(),
        streaming: (Array.isArray(call.ai_signals)
          ? call.ai_signals
          : []
        ).includes("streaming"),
      }))
      .sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      ),
    absence: inventory.absence ?? null,
  };
}

/**
 * Reads the inventory the live comparison is scored against. A file that
 * exists but is not a service inventory must fail closed here: otherwise an
 * empty or malformed object produces an empty expectation and the comparison
 * can pass without checking any service call.
 */
async function readServiceInventory(root) {
  const path = join(root, "evidence/service-inventory.json");
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new Error(
      `--live braucht ein lesbares evidence/service-inventory.json im Paket; ${path} ist nicht lesbar: ${error?.message ?? String(error)}`,
    );
  }
  let inventory;
  try {
    inventory = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `--live braucht ein lesbares evidence/service-inventory.json im Paket; ${path} ist kein gültiges JSON: ${error?.message ?? String(error)}`,
    );
  }
  if (
    !inventory ||
    typeof inventory !== "object" ||
    Array.isArray(inventory) ||
    !Array.isArray(inventory.calls)
  ) {
    throw new Error(
      `--live braucht ein lesbares evidence/service-inventory.json im Paket; ${path} enthält kein calls[]-Inventar.`,
    );
  }
  return inventory;
}

async function checkLive(root, scenario, storedInventory, liveUrl) {
  const problems = [];
  const capture = await liveCapture({
    ...scenario,
    start_url: {
      ...(scenario.start_url || {}),
      url: liveUrl || scenario.start_url?.url,
    },
  });
  if (process.env.REA_REPLAY_DEBUG) {
    await writeFile(
      process.env.REA_REPLAY_DEBUG,
      `${JSON.stringify({ dom: capture.dom, storage: capture.storage }, null, 2)}\n`,
      "utf8",
    );
  }
  const raw = JSON.parse(
    await readFile(join(root, "capture/raw-capture.json"), "utf8"),
  );
  const normalized = raw.normalized_result || raw;
  const storedArtifacts =
    normalized.steps?.flatMap((step) => Object.entries(step.artifacts || {})) ??
    [];
  const storedDom = storedArtifacts
    .filter(([name]) => name === "dom")
    .at(-1)?.[1]?.value?.text;
  const domExpected = storedDom ? sha256(normalizedDom(storedDom)) : null;
  if (domExpected && domExpected !== capture.dom_sha256) {
    problems.push(
      "Normalisiertes DOM stimmt nicht mit der Rohaufnahme überein.",
    );
  }
  const network = compareNetwork(
    normalizedNetwork(
      rawTransactions(normalized),
      liveUrl || scenario.start_url?.url,
    ),
    normalizedNetwork(capture.transactions, liveUrl || scenario.start_url?.url),
  );
  if (!network.pass) {
    problems.push(
      `${network.missing.length} aufgezeichnete Netzwerktransaktion(en) fehlen live.`,
    );
  }
  const storedStorage = normalizeStorage(
    storedArtifacts.filter(([name]) => name === "storage").at(-1)?.[1]?.value,
  );
  if (JSON.stringify(storedStorage) !== JSON.stringify(capture.storage)) {
    problems.push(
      "Normalisierter Storage stimmt nicht mit der Rohaufnahme überein.",
    );
  }
  const liveServices = serviceInventory({
    targetUrl: liveUrl || scenario.start_url?.url,
    capture: {
      completeness: { status: "complete", missing_sections: [] },
      events: {
        retained: capture.transactions.length + capture.frames.length,
        items: [
          ...capture.transactions.map((entry, index) => ({
            sequence: index + 1,
            kind: entry.status === null ? "request" : "response",
            transaction_id: `live-${index}`,
            method: entry.method,
            status: entry.status,
            url: { url: entry.url },
            resource_type: "fetch",
            body: entry.response_body,
          })),
          ...capture.frames.map((frame, index) => ({
            sequence: capture.transactions.length + index + 1,
            kind: `websocket-frame-${frame.direction}`,
            url: { url: frame.url },
            payload_text: frame.payload_text,
          })),
        ],
      },
      scenario: { action_count: scenario.actions?.length ?? 0 },
      steps: [{ action: "goto_start" }],
    },
    requests: capture.transactions,
    // The live check compares the runtime service surface. Static source
    // coverage is already proven by the package inventory and must not be
    // re-derived from a rendered page or its response bodies.
    sources: [],
    coverage: {
      routes: { expected: 1, observed: 1, complete: true },
      actions: {
        expected: scenario.actions?.length ?? 0,
        observed: scenario.actions?.length ?? 0,
        complete: true,
      },
    },
  });
  const expectedServices = serviceSummary(storedInventory);
  const liveSummary = serviceSummary(liveServices);
  if (
    JSON.stringify(expectedServices.providers) !==
    JSON.stringify(liveSummary.providers)
  ) {
    problems.push("Service-Provider unterscheiden sich von der Rohaufnahme.");
  }
  if (
    JSON.stringify(expectedServices.calls) !== JSON.stringify(liveSummary.calls)
  ) {
    problems.push(
      "Service-Aufrufstruktur unterscheidet sich von der Rohaufnahme.",
    );
  }
  if (JSON.stringify(expectedServices.ai) !== JSON.stringify(liveSummary.ai)) {
    problems.push(
      "KI-Struktur (Provider, Modell, Endpoint, Signale, Streaming) unterscheidet sich von der Rohaufnahme.",
    );
  }
  return {
    id: "live.comparison",
    pass: problems.length === 0,
    detail: {
      url: capture.url,
      dom_sha256: capture.dom_sha256,
      stored_dom_sha256: domExpected,
      network: {
        expected: rawTransactions(normalized).length,
        observed: capture.transactions.length,
        missing: network.missing.slice(0, 20),
        extra: network.extra.slice(0, 20),
      },
      storage: capture.storage,
      services: liveSummary,
      expected_services: expectedServices,
      workers: capture.workers,
      websocket_frames: capture.frames.length,
      problems,
    },
  };
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
  process.stdout.write(
    "Usage: node audit/scripts/replay-verify.mjs <package> [--rebuild <built-site>] [--route-sweep <json>] [--live <url>] [--receipt <json>]\n" +
      "Ohne Flags: Offline-Lauf aus capture/scenario.json, capture/raw-capture.json, evidence/route-sweep.json und den Paketbelegen; kein Browser und kein Playwright.\n" +
      "--rebuild rendert die gebaute Web-Wurzel in Chromium; den Routen-Sweep liest es aus --route-sweep <json> oder evidence/route-sweep.json. --live öffnet das Szenario gegen die angegebene URL.\n",
  );
  process.exit(args.length === 0 ? 2 : 0);
}
const packageRoot = resolve(args[0]);
const packagedSweep = join(packageRoot, "evidence/route-sweep.json");
const rebuild = option(args, "--rebuild");
const sweepPath =
  option(args, "--route-sweep") ??
  (existsSync(packagedSweep) ? packagedSweep : null);
const liveUrl = option(args, "--live");
const receiptPath = resolve(
  option(args, "--receipt") ??
    join(dirname(packageRoot), "replay-receipt.json"),
);

const checks = [];

checks.push(
  await safeCheck("package.integrity", () => checkPackage(packageRoot)),
);
checks.push(await safeCheck("capture.raw", () => checkCapture(packageRoot)));
checks.push(
  await safeCheck("route-sweep.complete", () =>
    checkRouteSweep(packageRoot, sweepPath),
  ),
);
checks.push(
  await safeCheck("transcript.acceptance", () =>
    checkTranscriptAcceptance(packageRoot),
  ),
);
if (rebuild && sweepPath) {
  checks.push(
    await safeCheck("rebuild.fidelity", () =>
      checkRebuild(packageRoot, resolve(rebuild), resolve(sweepPath)),
    ),
  );
}
if (rebuild && !sweepPath) {
  checks.push({
    id: "rebuild.fidelity",
    pass: false,
    detail: {
      problems: [
        "--rebuild braucht einen Routen-Sweep mit --route-sweep <json>; ohne ihn ist die Browser-Fidelity nicht belegbar.",
      ],
    },
  });
}

if (liveUrl) {
  checks.push(
    await safeCheck("live.comparison", async () => {
      const storedInventory = await readServiceInventory(packageRoot);
      const scenario = JSON.parse(
        await readFile(join(packageRoot, "capture/scenario.json"), "utf8"),
      );
      return checkLive(packageRoot, scenario, storedInventory, liveUrl);
    }),
  );
}

const mode = liveUrl ? "live" : rebuild ? "rebuild" : "offline";
let liveCheck = checks.find((check) => check.id === "live.comparison");
if (mode === "live" && !liveCheck) {
  liveCheck = {
    id: "live.comparison",
    pass: false,
    detail: {
      problems: [
        "--live hat keinen live.comparison-Check erzeugt; der Lauf ist ohne diesen Nachweis nicht bestanden.",
      ],
    },
  };
  checks.push(liveCheck);
}

const pass = checks.length > 0 && checks.every((check) => check.pass);
const receipt = {
  schema: SCHEMA,
  schema_version: SCHEMA_VERSION,
  package: packageRoot,
  target_url: liveUrl || null,
  mode,
  generated_at: new Date().toISOString(),
  exit_code: pass ? 0 : 1,
  pass,
  checks,
  live: liveCheck?.detail ?? null,
};
await mkdir(dirname(receiptPath), { recursive: true });
await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
process.stdout.write(
  `${JSON.stringify(
    {
      receipt: receiptPath,
      pass,
      exit_code: receipt.exit_code,
      checks: checks.map(
        (check) => `${check.pass ? "PASS" : "FAIL"} ${check.id}`,
      ),
    },
    null,
    2,
  )}\n`,
);
process.exit(receipt.exit_code);

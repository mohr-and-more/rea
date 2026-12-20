#!/usr/bin/env node
/**
 * Renders every route in a site-route inventory and records the result.
 *
 * A route is never skipped: a failed navigation is retried once and then kept
 * as a named failure with its HTTP status or error. The rendered DOM digest
 * proves that the browser reached the route, not merely that a file exists.
 *
 *   node scripts/blueprint-route-sweep.mjs \
 *     --base http://127.0.0.1:8901 \
 *     --routes surface/site-routes.json \
 *     --out evidence/route-sweep.json \
 *     --concurrency 4 --settle-ms 1500
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { chromium } from "playwright-core";

const DEFAULTS = Object.freeze({
  concurrency: 4,
  settleMs: 1500,
  timeoutMs: 30000,
  out: "evidence/route-sweep.json",
});

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      throw new Error(`unexpected argument ${JSON.stringify(token)}`);
    }
    const [name, inline] = token.slice(2).split("=", 2);
    const value = inline ?? argv[index + 1];
    if (value === undefined) throw new Error(`missing value for --${name}`);
    args[name] = value;
    if (inline === undefined) index += 1;
  }
  return args;
}

function numberArg(value, name) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`--${name} must be a positive integer`);
  }
  return parsed;
}

const SYSTEM_BROWSERS = [
  "/snap/bin/chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

function defaultBrowserPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  // Hosted CI runners ship Chrome instead of a Playwright-managed browser.
  if (process.env.REA_BROWSER_EXECUTABLE) {
    return process.env.REA_BROWSER_EXECUTABLE;
  }
  return SYSTEM_BROWSERS.find((candidate) => existsSync(candidate));
}

/**
 * Turns an inventory into browser targets. The inventory may be a bare array or
 * `{ routes: [...] }`; a target's `url` is deliberately ignored so the same
 * inventory can be swept against the live origin or the served rebuild.
 */
export function routeTargets(inventory, base) {
  const routes = Array.isArray(inventory)
    ? inventory
    : Array.isArray(inventory?.routes)
      ? inventory.routes
      : [];
  const baseUrl = base.endsWith("/") ? base : `${base}/`;
  return routes
    .map((entry) => {
      const rawPath =
        typeof entry === "string" ? entry : (entry?.path ?? entry?.url);
      if (!rawPath) return null;
      const routePath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
      return {
        path: routePath,
        url: new URL(routePath.replace(/^\//, ""), baseUrl).href,
      };
    })
    .filter(Boolean);
}

function cleanText(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

async function renderOnce(context, target, settleMs, timeoutMs) {
  const page = await context.newPage();
  try {
    const response = await page.goto(target.url, {
      waitUntil: "load",
      timeout: timeoutMs,
    });
    if (settleMs > 0) await page.waitForTimeout(settleMs);
    const rendered = await page.evaluate(() => {
      const heading = globalThis.document.querySelector("h1");
      return {
        title: globalThis.document.title,
        h1: heading?.textContent ?? "",
        html: globalThis.document.documentElement.outerHTML,
      };
    });
    return {
      status: response?.status() ?? null,
      title: cleanText(rendered.title),
      h1: cleanText(rendered.h1),
      dom_sha256: sha256(rendered.html),
    };
  } finally {
    await page.close();
  }
}

async function observeRoute(context, target, settleMs, timeoutMs) {
  let last = null;
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      last = await renderOnce(context, target, settleMs, timeoutMs);
      if (last.status === 200) {
        return { ...target, ...last, error: null, attempts: attempt };
      }
      lastError =
        last.status === null
          ? "navigation returned no response"
          : `HTTP ${last.status}`;
    } catch (error) {
      lastError = String(error?.message ?? error);
    }
  }
  return {
    ...target,
    status: last?.status ?? null,
    title: last?.title ?? null,
    h1: last?.h1 ?? null,
    dom_sha256: last?.dom_sha256 ?? null,
    error: lastError,
    attempts: 2,
  };
}

/**
 * Sweeps `routes` against `base` with a bounded browser pool.
 *
 * Each worker owns one context; pages are closed after every route so a broken
 * page cannot leak into the next observation.
 */
export async function sweepRoutes({
  base,
  routes,
  concurrency = DEFAULTS.concurrency,
  settleMs = DEFAULTS.settleMs,
  timeoutMs = DEFAULTS.timeoutMs,
  browserPath = defaultBrowserPath(),
} = {}) {
  if (!base) throw new Error("sweepRoutes needs a base URL");
  const targets = routeTargets(routes, base);
  const startedAt = new Date().toISOString();
  const browser = await chromium.launch({
    headless: true,
    ...(browserPath ? { executablePath: browserPath } : {}),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const origin = new URL(base).origin;
  const workerCount = Math.min(concurrency, Math.max(1, targets.length));
  const results = new Array(targets.length);
  const contexts = [];
  try {
    for (let index = 0; index < workerCount; index += 1) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        deviceScaleFactor: 1,
        locale: "de-DE",
        timezoneId: "Europe/Berlin",
        reducedMotion: "reduce",
      });
      await context.route("**/*", (route) => {
        const requestUrl = new URL(route.request().url());
        if (
          (requestUrl.protocol === "http:" ||
            requestUrl.protocol === "https:") &&
          requestUrl.origin !== origin
        ) {
          return route.abort();
        }
        return route.continue();
      });
      contexts.push(context);
    }
    let next = 0;
    const worker = async (context) => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= targets.length) return;
        results[index] = await observeRoute(
          context,
          targets[index],
          settleMs,
          timeoutMs,
        );
      }
    };
    await Promise.all(contexts.map((context) => worker(context)));
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await browser.close();
  }
  const ok = results.filter(
    (route) => route.status === 200 && route.error === null,
  ).length;
  return {
    base,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    routes: results,
    summary: { total: results.length, ok, failed: results.length - ok },
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.base) throw new Error("--base <url> is required");
  if (!args.routes) throw new Error("--routes <site-routes.json> is required");
  const concurrency = numberArg(
    args.concurrency ?? String(DEFAULTS.concurrency),
    "concurrency",
  );
  const settleMs = Number(args["settle-ms"] ?? DEFAULTS.settleMs);
  if (!Number.isFinite(settleMs) || settleMs < 0) {
    throw new Error("--settle-ms must be a non-negative number");
  }
  const timeoutMs = numberArg(
    args["timeout-ms"] ?? String(DEFAULTS.timeoutMs),
    "timeout-ms",
  );
  const inventory = JSON.parse(await readFile(args.routes, "utf8"));
  const result = await sweepRoutes({
    base: args.base,
    routes: inventory,
    concurrency,
    settleMs,
    timeoutMs,
    browserPath: args.browser ?? defaultBrowserPath(),
  });
  const out = args.out ?? DEFAULTS.out;
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(
    `${result.summary.ok}/${result.summary.total} Routen gerendert, ${result.summary.failed} fehlgeschlagen\n${out}\n`,
  );
  if (result.summary.failed > 0) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    process.stderr.write(`blueprint-route-sweep: ${error?.message ?? error}\n`);
    process.exitCode = 1;
  });
}

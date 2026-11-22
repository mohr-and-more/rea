#!/usr/bin/env node
/**
 * Reproduces O2: measure the allowed dynamic region in the live page and in
 * the rebuild, capture the rebuild screenshot under one fixed scenario, and
 * compare it with the reference screenshot.
 *
 * The mask is derived from the live and rebuild DOM rects; it is never a
 * guessed rectangle. `--fixture-count` freezes the external GitHub star
 * counter at the value visible in the reference so the packed state is
 * deterministic; the counter itself is covered by the measured mask.
 *
 * Usage:
 *   node scripts/blueprint-pixel-diff.mjs \
 *     --reference artifacts/captures/rea-tools/screenshot.png \
 *     --rebuild-url http://127.0.0.1:8901/ \
 *     --live-url https://rea.tools/ \
 *     --screenshot artifacts/captures/rea-tools/rebuild-screenshot.png \
 *     --out artifacts/captures/rea-tools/pixel-diff.json
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { chromium } from "playwright-core";
import { decodePng, diffPixels } from "../ui/blueprint/pixel.mjs";

const DEFAULTS = {
  viewport: "1280x900",
  dpr: 1,
  locale: "de-DE",
  timezone: "Europe/Berlin",
  settleMs: 3500,
  timeoutMs: 30000,
  selector: ".nav-github",
  counterSelector: ".nav-github-count",
  padding: 2,
  fixtureUrl: "https://api.github.com/repos/morluto/rea",
  fixtureCount: 473797,
  rebuildUrl: "http://127.0.0.1:8901/",
  screenshot: "artifacts/captures/rea-tools/rebuild-screenshot.png",
  out: "artifacts/captures/rea-tools/pixel-diff.json",
  referenceLabel: "surface/screenshot.png",
  screenshotLabel: "surface/rebuild-screenshot.png",
};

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
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`--${name} must be a non-negative number`);
  }
  return parsed;
}

function viewportArg(value) {
  const match = /^(\d+)x(\d+)$/.exec(value);
  if (!match) throw new Error("--viewport must look like 1280x900");
  return { width: Number(match[1]), height: Number(match[2]) };
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function buildMask(rect, viewport, padding) {
  const left = Math.max(0, rect.x - padding);
  const top = Math.max(0, rect.y - padding);
  const right = Math.min(viewport.width, rect.x + rect.width + padding);
  const bottom = Math.min(viewport.height, rect.y + rect.height + padding);
  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  };
}

async function withPage(options, callback) {
  const browser = await chromium.launch({
    headless: true,
    ...(options.browserPath ? { executablePath: options.browserPath } : {}),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    const context = await browser.newContext({
      viewport: options.viewport,
      deviceScaleFactor: options.dpr,
      locale: options.locale,
      timezoneId: options.timezone,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    if (options.fixture) {
      await page.route(options.fixture.url, (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "access-control-allow-origin": "*" },
          body: JSON.stringify(options.fixture.body),
        }),
      );
    }
    await page.goto(options.url, {
      waitUntil: "load",
      timeout: options.timeoutMs,
    });
    if (options.waitForSelector) {
      await page.waitForSelector(options.waitForSelector, {
        state: "visible",
        timeout: options.timeoutMs,
      });
    }
    if (options.settleMs > 0) await page.waitForTimeout(options.settleMs);
    return await callback(page);
  } finally {
    await browser.close();
  }
}

async function measureRects(page, selector, counterSelector) {
  return page.evaluate(
    ({ linkSelector, countSelector }) => {
      const read = (value) => {
        const node = globalThis.document.querySelector(value);
        if (!node) return null;
        const box = node.getBoundingClientRect();
        const style = globalThis.getComputedStyle(node);
        return {
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          visible:
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            box.width > 0 &&
            box.height > 0,
          text: (node.textContent || "").trim(),
        };
      };
      return { link: read(linkSelector), counter: read(countSelector) };
    },
    { linkSelector: selector, countSelector: counterSelector },
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const viewport = viewportArg(args.viewport ?? DEFAULTS.viewport);
  const dpr = numberArg(args.dpr ?? DEFAULTS.dpr, "dpr");
  const settleMs = numberArg(args.settleMs ?? DEFAULTS.settleMs, "settle-ms");
  const timeoutMs = numberArg(
    args["timeout-ms"] ?? DEFAULTS.timeoutMs,
    "timeout-ms",
  );
  const padding = numberArg(args.padding ?? DEFAULTS.padding, "padding");
  const fixtureCount = numberArg(
    args["fixture-count"] ?? DEFAULTS.fixtureCount,
    "fixture-count",
  );
  const selector = args.selector ?? DEFAULTS.selector;
  const counterSelector = args["counter-selector"] ?? DEFAULTS.counterSelector;
  const referencePath = args.reference;
  if (!referencePath) {
    throw new Error("--reference <png> is required");
  }
  const rebuildUrl = args["rebuild-url"] ?? DEFAULTS.rebuildUrl;
  const liveUrl = args["live-url"] ?? null;
  const screenshotPath = args.screenshot ?? DEFAULTS.screenshot;
  const outPath = args.out ?? DEFAULTS.out;
  const browserPath =
    args.browser ?? process.env.CHROMIUM_PATH ?? "/snap/bin/chromium";
  const fixtureUrl = args["fixture-url"] ?? DEFAULTS.fixtureUrl;
  const scenario = {
    viewport: `${viewport.width}x${viewport.height}`,
    dpr,
    locale: args.locale ?? DEFAULTS.locale,
    timezone: args.timezone ?? DEFAULTS.timezone,
    settle_ms: settleMs,
    reduced_motion: "reduce",
  };
  const common = {
    browserPath,
    viewport,
    dpr,
    locale: scenario.locale,
    timezone: scenario.timezone,
    settleMs,
    timeoutMs,
  };

  let live = null;
  let liveError = null;
  if (liveUrl) {
    try {
      live = await withPage({ ...common, url: liveUrl }, (page) =>
        measureRects(page, selector, counterSelector),
      );
    } catch (error) {
      liveError = String(error?.message ?? error);
    }
  }

  const rebuild = await withPage(
    {
      ...common,
      url: rebuildUrl,
      waitForSelector: counterSelector,
      fixture: {
        url: fixtureUrl,
        body: { stargazers_count: fixtureCount },
      },
    },
    async (page) => {
      const rects = await measureRects(page, selector, counterSelector);
      await mkdir(path.dirname(screenshotPath), { recursive: true });
      await page.screenshot({ path: screenshotPath, fullPage: false });
      return rects;
    },
  );

  if (!rebuild.link || !rebuild.link.visible) {
    throw new Error(
      `selector ${JSON.stringify(selector)} resolves to no visible node at ${rebuildUrl}`,
    );
  }
  const mask = buildMask(rebuild.link, viewport, padding);
  const liveMask =
    live?.link && live.link.visible
      ? buildMask(live.link, viewport, padding)
      : null;
  const referenceBytes = await readFile(referencePath);
  const rebuildBytes = await readFile(screenshotPath);
  const expected = decodePng(referenceBytes);
  const actual = decodePng(rebuildBytes);
  if (expected.width !== actual.width || expected.height !== actual.height) {
    throw new Error(
      `screenshot dimensions differ: reference ${expected.width}x${expected.height}, rebuild ${actual.width}x${actual.height}`,
    );
  }
  const diff = diffPixels(expected, actual, { mask });
  const exact = diff.exact === true;
  const record = {
    schema: "rea.pixel-diff",
    schema_version: 1,
    scenario,
    reference: {
      path: args["reference-label"] ?? DEFAULTS.referenceLabel,
      width: expected.width,
      height: expected.height,
      sha256: sha256(referenceBytes),
    },
    rebuild: {
      url: rebuildUrl,
      screenshot: args["screenshot-label"] ?? DEFAULTS.screenshotLabel,
      width: actual.width,
      height: actual.height,
      sha256: sha256(rebuildBytes),
    },
    mask: {
      selector,
      counter_selector: counterSelector,
      padding,
      live_rect: live?.link ?? null,
      live_mask: liveMask,
      live_error: liveError,
      rebuild_rect: rebuild.link,
      counter_rect: rebuild.counter,
      counter_visible: rebuild.counter?.visible === true,
      rect: mask,
    },
    fixture: {
      url: fixtureUrl,
      stargazers_count: fixtureCount,
      why: "Der Sternzähler ist externe Dynamik; der gepackte Wert stellt den im Referenz-Screenshot belegten Layoutzustand wieder her und wird von der Maske abgedeckt.",
    },
    diff,
    verdict: exact ? "exact" : "different",
    why: exact
      ? "0 abweichende Pixel außerhalb der gemessenen Maske; reduced motion; Sternzähler auf den Referenzwert fixiert."
      : `Abweichung außerhalb der Maske: ${JSON.stringify(diff.bbox)}`,
  };
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(
    JSON.stringify({
      out: outPath,
      screenshot: screenshotPath,
      exact,
      differing: diff.differing,
      masked: diff.masked,
      bbox: diff.bbox,
      mask,
      live_rect: live?.link ?? null,
      rebuild_rect: rebuild.link,
      reference_sha256: record.reference.sha256,
      rebuild_sha256: record.rebuild.sha256,
    }),
  );
  if (!exact) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`blueprint-pixel-diff: ${error?.message ?? error}`);
  process.exitCode = 1;
});

/**
 * Measures the one allowed dynamic region and captures the rebuild screenshot.
 *
 * The mask is never guessed: both the live page and the rebuild are loaded in
 * the same Chromium viewport, the selector is resolved in each DOM, and the
 * rectangle is expanded by two pixels. If the selector is absent, the caller
 * gets `MaskNotMeasuredError` and must keep O2 open; if Chromium cannot start,
 * it gets `BrowserUnavailableError` and must not compare without a mask.
 */

import { chromium } from "playwright-core";

export const DEFAULT_VIEWPORT = Object.freeze({
  width: 1280,
  height: 900,
  dpr: 1,
  locale: "de-DE",
  timezone: "Europe/Berlin",
  settleMs: 3500,
  reducedMotion: "reduce",
});

export class MaskNotMeasuredError extends Error {
  constructor(message) {
    super(message);
    this.name = "MaskNotMeasuredError";
    this.code = "mask_not_measured";
  }
}

export class BrowserUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = "BrowserUnavailableError";
    this.code = "browser_unavailable";
  }
}

async function withPage(
  {
    url,
    browserPath,
    width = DEFAULT_VIEWPORT.width,
    height = DEFAULT_VIEWPORT.height,
    dpr = DEFAULT_VIEWPORT.dpr,
    locale = DEFAULT_VIEWPORT.locale,
    timezone = DEFAULT_VIEWPORT.timezone,
    settleMs = DEFAULT_VIEWPORT.settleMs,
    reducedMotion = DEFAULT_VIEWPORT.reducedMotion,
    timeoutMs = 30000,
  },
  callback,
) {
  if (typeof url !== "string" || !url) {
    throw new Error("a page URL is required");
  }
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      ...(browserPath ? { executablePath: browserPath } : {}),
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  } catch (error) {
    throw new BrowserUnavailableError(
      `Chromium could not be started: ${error?.message ?? error}`,
    );
  }
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: dpr,
      locale,
      timezoneId: timezone,
      reducedMotion,
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "load", timeout: timeoutMs });
    if (settleMs > 0) await page.waitForTimeout(settleMs);
    return await callback(page, context);
  } finally {
    await browser.close();
  }
}

/** Resolves `selector` in the loaded page and returns the padded CSS rect. */
export async function measureMask({
  url,
  browserPath,
  selector = ".nav-github-count",
  width,
  height,
  dpr,
  locale,
  timezone,
  settleMs,
  reducedMotion,
  timeoutMs,
  padding = 2,
} = {}) {
  return withPage(
    {
      url,
      browserPath,
      width,
      height,
      dpr,
      locale,
      timezone,
      settleMs,
      reducedMotion,
      timeoutMs,
    },
    async (page) => {
      const rect = await page.evaluate((value) => {
        const node = document.querySelector(value);
        if (!node) return null;
        const box = node.getBoundingClientRect();
        return {
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
        };
      }, selector);
      if (
        !rect ||
        !Number.isFinite(rect.width) ||
        !Number.isFinite(rect.height)
      ) {
        throw new MaskNotMeasuredError(
          `selector ${JSON.stringify(selector)} resolves to no measured node at ${url}`,
        );
      }
      const viewportWidth = width ?? DEFAULT_VIEWPORT.width;
      const viewportHeight = height ?? DEFAULT_VIEWPORT.height;
      const left = Math.max(0, rect.x - padding);
      const top = Math.max(0, rect.y - padding);
      const right = Math.min(viewportWidth, rect.x + rect.width + padding);
      const bottom = Math.min(viewportHeight, rect.y + rect.height + padding);
      return {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
        dpr: dpr ?? DEFAULT_VIEWPORT.dpr,
        selector,
        url,
        measured: rect,
      };
    },
  );
}

/** Captures the viewport screenshot used by the pixel comparison. */
export async function capturePage({
  url,
  browserPath,
  outPath,
  width,
  height,
  dpr,
  locale,
  timezone,
  settleMs,
  reducedMotion,
  timeoutMs,
  waitForSelector,
} = {}) {
  if (!outPath) throw new Error("capturePage needs an outPath");
  return withPage(
    {
      url,
      browserPath,
      width,
      height,
      dpr,
      locale,
      timezone,
      settleMs,
      reducedMotion,
      timeoutMs,
    },
    async (page) => {
      if (waitForSelector) {
        await page.waitForSelector(waitForSelector, {
          state: "visible",
          timeout: timeoutMs ?? 30000,
        });
      }
      await page.screenshot({ path: outPath, fullPage: false });
      return {
        width: width ?? DEFAULT_VIEWPORT.width,
        height: height ?? DEFAULT_VIEWPORT.height,
        dpr: dpr ?? DEFAULT_VIEWPORT.dpr,
        path: outPath,
      };
    },
  );
}

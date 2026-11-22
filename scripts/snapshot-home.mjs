#!/usr/bin/env node
/**
 * Renders the rebuilt homepage and records the DOM and screenshot.
 *
 * This file travels in the blueprint as `audit/scripts/snapshot-home.mjs`.
 * Playwright is a verification-tool dependency, not a runtime dependency of
 * the static site; install `playwright-core` and use the Chromium binary.
 *
 *   node audit/scripts/snapshot-home.mjs <base-url> <out-dir> [--star-count 473945]
 */

import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const [base, outDir, ...rest] = process.argv.slice(2);
if (!base || !outDir) {
  console.error(
    "usage: node snapshot-home.mjs <base-url> <out-dir> [--star-count N]",
  );
  process.exit(2);
}
const starIndex = rest.indexOf("--star-count");
const starCount = starIndex >= 0 ? Number(rest[starIndex + 1]) : 473945;
const browserPath = process.env.CHROMIUM_PATH ?? "/snap/bin/chromium";

await mkdir(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: browserPath,
  headless: true,
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
  locale: "de-DE",
  timezoneId: "Europe/Berlin",
  reducedMotion: "reduce",
});
const page = await context.newPage();
if (Number.isFinite(starCount)) {
  await page.route("https://api.github.com/repos/morluto/rea", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ stargazers_count: starCount }),
    }),
  );
}
const response = await page.goto(base, { waitUntil: "load", timeout: 30000 });
await page.waitForTimeout(3500);
await writeFile(`${outDir}/rendered-home.html`, await page.content(), "utf8");
await page.screenshot({
  path: `${outDir}/rebuild-screenshot.png`,
  fullPage: false,
});
console.log(
  JSON.stringify({
    status: response?.status() ?? null,
    url: page.url(),
    star_count: starCount,
  }),
);
await browser.close();

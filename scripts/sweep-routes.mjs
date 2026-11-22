#!/usr/bin/env node
/**
 * Renders every route from surface/site-routes.json against a local static
 * server. Travels in the blueprint as `audit/scripts/sweep-routes.mjs`.
 *
 *   node audit/scripts/sweep-routes.mjs <base-url> <out.json> [--package .]
 *
 * Playwright is a verification-tool dependency, not a runtime dependency of the
 * static site; install `playwright-core` and provide Chromium.
 */

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const args = process.argv.slice(2);
const base = args[0];
const out = args[1];
const packageIndex = args.indexOf("--package");
const packageRoot = packageIndex >= 0 ? args[packageIndex + 1] : ".";
if (!base || !out) {
  console.error(
    "usage: node sweep-routes.mjs <base-url> <out.json> [--package .]",
  );
  process.exit(2);
}
const inventory = JSON.parse(
  await readFile(`${packageRoot}/surface/site-routes.json`, "utf8"),
);
const paths = [...new Set(inventory.routes.map((route) => route.path))].sort();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? "/snap/bin/chromium",
  headless: true,
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
  locale: "de-DE",
  timezoneId: "Europe/Berlin",
  reducedMotion: "reduce",
});
const results = [];
const started = new Date().toISOString();
let cursor = 0;

async function worker() {
  const page = await context.newPage();
  for (;;) {
    const index = cursor++;
    if (index >= paths.length) break;
    const path = paths[index];
    const url = new URL(path, base).toString();
    let status = null;
    let title = "";
    let h1 = "";
    let error = null;
    try {
      const response = await page.goto(url, {
        waitUntil: "load",
        timeout: 30000,
      });
      status = response?.status() ?? null;
      await page.waitForTimeout(1500);
      title = await page.title();
      h1 = (
        await page
          .locator("h1")
          .first()
          .textContent()
          .catch(() => "")
      ).trim();
      results.push({
        path,
        url,
        status,
        title,
        h1,
        dom_sha256: createHash("sha256")
          .update(await page.content())
          .digest("hex"),
        error,
        attempts: 1,
      });
    } catch (caught) {
      error = caught?.message ?? String(caught);
      results.push({
        path,
        url,
        status,
        title,
        h1,
        dom_sha256: null,
        error,
        attempts: 1,
      });
    }
  }
  await page.close();
}

await Promise.all(Array.from({ length: 4 }, () => worker()));
await browser.close();
results.sort((left, right) => (left.path < right.path ? -1 : 1));
const summary = {
  total: paths.length,
  ok: results.filter((item) => !item.error && item.status === 200).length,
  failed: results.filter((item) => item.error || item.status !== 200).length,
};
await writeFile(
  out,
  `${JSON.stringify(
    {
      base,
      started_at: started,
      finished_at: new Date().toISOString(),
      routes: results,
      summary,
    },
    null,
    2,
  )}\n`,
  "utf8",
);
console.log(JSON.stringify(summary));

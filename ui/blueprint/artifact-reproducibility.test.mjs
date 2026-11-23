import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  compareReports,
  isReportPath,
  unpackZip,
} from "./artifact-reproducibility.mjs";

const directories = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("artifact reproducibility reports", () => {
  it("selects reports and excludes target source and scanners", () => {
    expect(isReportPath("MANIFEST.json")).toBe(true);
    expect(isReportPath("audit/proofs.json")).toBe(true);
    expect(isReportPath("evidence/service-inventory.json")).toBe(true);
    expect(isReportPath("surface/site-routes.json")).toBe(true);
    expect(isReportPath("BLUEPRINT.md")).toBe(true);
    expect(isReportPath("source/web/project/package.json")).toBe(false);
    expect(isReportPath("audit/scripts/replay-verify.mjs")).toBe(false);
    expect(isReportPath("surface/screenshot.png")).toBe(false);
  });

  it("fails on a changed or missing report and ignores source-only changes", () => {
    const original = new Map([
      ["MANIFEST.json", Buffer.from('{"a":1}\n')],
      ["audit/proofs.json", Buffer.from("{}\n")],
      ["source/web/project/index.html", Buffer.from("old")],
    ]);
    const rebuilt = new Map([
      ["MANIFEST.json", Buffer.from('{"a":2}\n')],
      ["source/web/project/index.html", Buffer.from("new")],
    ]);
    const result = compareReports(original, rebuilt);
    expect(result.compared).toBe(2);
    expect(result.changed.map((item) => item.path)).toEqual(["MANIFEST.json"]);
    expect(result.missing).toEqual([
      { path: "audit/proofs.json", side: "rebuilt" },
    ]);
  });

  it("unpacks package files and returns only report-like entries", async () => {
    const writer = new ZipWriter(new Uint8ArrayWriter());
    await writer.add("MANIFEST.json", new TextReader('{"ok":true}\n'));
    await writer.add("source/web/project/index.html", new TextReader("<html>"));
    const bytes = await writer.close();
    const root = await mkdtemp(join(tmpdir(), "rea-artifact-test-"));
    directories.push(root);
    const reports = await unpackZip(bytes, root);
    expect([...reports.keys()]).toEqual(["MANIFEST.json"]);
    expect(reports.get("MANIFEST.json").toString("utf8")).toBe('{"ok":true}\n');
    expect(
      await readFile(join(root, "source/web/project/index.html"), "utf8"),
    ).toBe("<html>");
  });
});

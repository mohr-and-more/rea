#!/usr/bin/env node
/**
 * Runs the packaged acceptance checks against a rebuilt static site.
 *
 * This CLI travels inside the blueprint as
 * `audit/scripts/verify-rebuild.mjs`. It needs only Node and the files in the
 * unpacked package; it never loads the original target or this repository.
 *
 *   node audit/scripts/verify-rebuild.mjs <package> <built-site> [--route-sweep <json>] [--out <json>]
 *
 * `<built-site>` is the directory that contains the rebuilt `index.html` (for
 * this web blueprint, `source/web/project/_site` is the reference material and
 * a copied/healed build root is the rebuild). The optional route sweep is the
 * JSON produced by a browser sweep against that rebuild; with it the fidelity
 * report contains the render criterion as well.
 */

import {
  cp,
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runFidelity } from "../ui/blueprint/fidelity.mjs";

const USAGE = `Usage: node audit/scripts/verify-rebuild.mjs <package> <built-site> [--dom <html>] [--route-sweep <json>] [--out <json>]

Prüft die mitgelieferten Abnahmekriterien gegen einen Rebuild. <built-site>
muss index.html enthalten; --route-sweep ergänzt die Render-Prüfung.`;

function option(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value) throw new Error(`${name} braucht einen Wert`);
  return value;
}

function hasFiles(args, name) {
  return args.includes(name);
}

const args = process.argv.slice(2);
if (args.length === 0 || hasFiles(args, "--help") || hasFiles(args, "-h")) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(args.length === 0 ? 2 : 0);
}

const packageRoot = resolve(args[0]);
const siteRoot = resolve(args[1]);
const routeSweep = option(args, "--route-sweep");
const domSnapshot = option(args, "--dom");
const out = resolve(
  option(args, "--out") ?? join(dirname(packageRoot), "rebuild-report.json"),
);

const fail = (message, code = "verify-rebuild") => {
  process.stderr.write(`${code}: ${message}\n`);
  process.exit(1);
};

for (const [label, path] of [
  ["package", packageRoot],
  ["built-site", siteRoot],
]) {
  const info = await stat(path).catch(() => null);
  if (!info?.isDirectory()) fail(`${label} ist kein Verzeichnis: ${path}`);
}
const siteIndex = join(siteRoot, "index.html");
if (!existsSync(siteIndex))
  fail(`built-site enthält kein index.html: ${siteRoot}`);

const work = await mkdtemp(join(tmpdir(), "rea-verify-rebuild-"));
try {
  // The acceptance file mixes build checks (DOM) with package-integrity
  // checks (the package's own evidence and surface). A rebuild workspace needs
  // the package's reference metadata for the latter; only the homepage DOM is
  // replaced by the bytes of the built site.
  for (const directory of ["evidence", "surface", "source/web/assets"]) {
    const source = join(packageRoot, directory);
    if (!existsSync(source)) fail(`Paket enthält ${directory} nicht`);
    await cp(source, join(work, directory), { recursive: true });
  }
  const domSource = domSnapshot ? resolve(domSnapshot) : siteIndex;
  if (!existsSync(domSource)) fail(`DOM-Snapshot fehlt: ${domSource}`);
  await copyFile(domSource, join(work, "surface", "dom.html"));

  if (routeSweep) {
    if (!existsSync(resolve(routeSweep))) {
      fail(`Routen-Sweep fehlt: ${routeSweep}`);
    }
    await mkdir(join(work, "evidence"), { recursive: true });
    await copyFile(
      resolve(routeSweep),
      join(work, "evidence", "rebuild-route-sweep.json"),
    );
  }

  const report = await runFidelity({ package: packageRoot, rebuild: work });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  process.stdout.write(
    `Rebuild-Bericht: ${report.verdict} · ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped, ${report.summary.unexecutable} unexecutable\n${out}\n`,
  );
  process.exit(report.verdict === "pass" ? 0 : 1);
} catch (error) {
  process.stderr.write(
    `${error?.code ?? "verify-rebuild"}: ${error?.message ?? error}\n`,
  );
  process.exit(1);
} finally {
  await rm(work, { recursive: true, force: true }).catch(() => {});
}

#!/usr/bin/env node
/**
 * Acceptance-first loop for a blueprint rebuild.
 *
 * Usage:
 *   node audit/scripts/acceptance-loop.mjs <paket> <rebuild> [optionen]
 *
 * The first run against an empty rebuild writes all criteria as failures with
 * their rule pointer and expected artifact. The agent fixes one group, runs the
 * same command again, and repeats until the summary says 140/140. A criterion
 * is never answered from the package's own DOM when the rebuild is empty.
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import {
  buildEvidenceIndex,
  buildReport,
  decorateVerdicts,
  emptyVerdicts,
  renderMarkdown,
} from "../ui/blueprint/acceptance-loop.mjs";
import { runFidelity } from "../ui/blueprint/fidelity.mjs";
import { verifyPackageDir } from "../ui/blueprint/package-verify.mjs";

const USAGE = `node audit/scripts/acceptance-loop.mjs <paket> <rebuild> [optionen]

  --dom <html>          gerenderte Startseite statt <rebuild>/index.html
  --route-sweep <json>  Browser-Sweep des Rebuilds (fügt ein 141. Kriterium hinzu)
  --out <json>          Bericht (Default: <rebuild>/../acceptance-status.json)
  --md <md>             Markdown-Liste (Default: <rebuild>/../ACCEPTANCE-STATUS.md)
  --no-md               keine Markdown-Datei
  --quiet               nur die Zusammenfassung
  -h, --help            diese Hilfe

Die Ausgabe muss außerhalb des Pakets liegen; --out/--md sonst explizit setzen.
Exit 0 nur wenn alle Kriterien bestanden sind, sonst 1.`;

function fail(message) {
  console.error(`acceptance-loop: ${message}`);
  process.exit(2);
}

function parse(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    if (argument === "--quiet") {
      options.quiet = true;
      continue;
    }
    if (argument === "--no-md") {
      options.noMd = true;
      continue;
    }
    if (["--dom", "--route-sweep", "--out", "--md"].includes(argument)) {
      const value = argv[index + 1];
      if (!value) fail(`${argument} braucht einen Pfad`);
      index += 1;
      const key = argument
        .slice(2)
        .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      options[key] = value;
      continue;
    }
    if (argument.startsWith("-")) fail(`unbekannte Option ${argument}`);
    positional.push(argument);
  }
  return { positional, options };
}

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isEmptyDirectory(path) {
  if (!existsSync(path)) return true;
  if (!(await isDirectory(path))) fail(`Rebuild ist kein Verzeichnis: ${path}`);
  return (await readdir(path)).length === 0;
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

async function sha256File(path) {
  const hash = createHash("sha256");
  hash.update(await readFile(path));
  return hash.digest("hex");
}

function isInside(root, target) {
  return resolve(target).startsWith(`${resolve(root)}${sep}`);
}

function stateLabel(state) {
  return (
    {
      empty: "leer",
      unbuilt: "ohne index.html",
      present: "vorhanden",
    }[state] ?? state
  );
}

async function main() {
  const { positional, options } = parse(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const [packageArgument, rebuildArgument] = positional;
  if (!packageArgument || !rebuildArgument) {
    fail(`Paket und Rebuild angeben.\n\n${USAGE}`);
  }
  const packageRoot = resolve(packageArgument);
  const rebuildRoot = resolve(rebuildArgument);
  if (!(await isDirectory(packageRoot))) {
    fail(`Paket ist kein Verzeichnis: ${packageRoot} (ZIP zuerst entpacken)`);
  }
  if (existsSync(rebuildRoot) && !(await isDirectory(rebuildRoot))) {
    fail(`Rebuild ist kein Verzeichnis: ${rebuildRoot}`);
  }

  const integrity = await verifyPackageDir(packageRoot);
  const violations = Array.isArray(integrity.violations)
    ? integrity.violations
    : [];
  // A generated README can name an optional evidence file the package does
  // not carry. That is a documentation warning for the strict package gate,
  // not a reason to stop a rebuild worklist; hash and manifest violations are
  // still fatal.
  const blocking = violations.filter(
    (violation) => violation.code !== "package.reference.unresolved",
  );
  if (!integrity.ok && blocking.length > 0) {
    const details = blocking
      .slice(0, 10)
      .map((violation) =>
        `${violation.code}: ${violation.subject ?? ""} ${
          violation.detail ?? ""
        }`.trim(),
      )
      .join("\n");
    fail(`Paketprüfung fehlgeschlagen:\n${details || "(ohne Details)"}`);
  }
  if (!integrity.ok && violations.length > 0) {
    console.warn(
      `acceptance-loop: ${violations.length} Dokumentreferenz(en) ohne Paketdatei; der Lauf fährt fort.`,
    );
  }

  const acceptance = await readJson(join(packageRoot, "acceptance.json"));
  if (!acceptance || !Array.isArray(acceptance.checks)) {
    fail("acceptance.json fehlt oder enthält keine checks");
  }
  const blueprint = (await readJson(join(packageRoot, "blueprint.json"))) ?? {};
  const manifest = (await readJson(join(packageRoot, "MANIFEST.json"))) ?? {};
  const acceptanceSha256 = await sha256File(
    join(packageRoot, "acceptance.json"),
  );
  const manifestHashes = new Map(
    (Array.isArray(manifest.files) ? manifest.files : []).map((entry) => [
      entry.path,
      entry.sha256,
    ]),
  );
  const evidenceIndex = buildEvidenceIndex(acceptance, {
    acceptanceSha256,
    manifestHashes,
  });

  const domPath = options.dom
    ? resolve(options.dom)
    : join(rebuildRoot, "index.html");
  if (options.dom && !existsSync(domPath)) {
    fail(`--dom nicht gefunden: ${domPath}`);
  }
  const present = existsSync(domPath);
  const state = present
    ? "present"
    : (await isEmptyDirectory(rebuildRoot))
      ? "empty"
      : "unbuilt";

  let verdicts;
  let work = null;
  if (state === "present") {
    work = await mkdtemp(join(tmpdir(), "acceptance-loop-"));
    for (const part of ["evidence", "surface", "source/web/assets"]) {
      const source = join(packageRoot, part);
      if (existsSync(source)) {
        await cp(source, join(work, part), { recursive: true });
      }
    }
    await mkdir(join(work, "surface"), { recursive: true });
    await cp(domPath, join(work, "surface", "dom.html"));
    if (options.routeSweep) {
      const sweep = resolve(options.routeSweep);
      if (!existsSync(sweep)) {
        fail(`--route-sweep nicht gefunden: ${sweep}`);
      }
      await mkdir(join(work, "evidence"), { recursive: true });
      await cp(sweep, join(work, "evidence", "rebuild-route-sweep.json"));
    }
    try {
      const report = await runFidelity({
        package: packageRoot,
        rebuild: work,
      });
      verdicts = decorateVerdicts(report, acceptance, evidenceIndex);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  } else {
    verdicts = emptyVerdicts(acceptance, evidenceIndex, state);
  }

  const report = buildReport({
    packageInfo: {
      id: blueprint.id ?? null,
      path: packageRoot,
      acceptance_sha256: acceptanceSha256,
      criteria: acceptance.checks.length,
    },
    rebuild: {
      path: rebuildRoot,
      dom: state === "present" ? domPath : null,
    },
    state,
    verdicts,
  });

  const outPath = resolve(
    options.out ?? join(dirname(rebuildRoot), "acceptance-status.json"),
  );
  const mdPath = resolve(
    options.md ?? join(dirname(rebuildRoot), "ACCEPTANCE-STATUS.md"),
  );
  if (
    isInside(packageRoot, outPath) ||
    (!options.noMd && isInside(packageRoot, mdPath))
  ) {
    fail(
      "Ausgabe darf nicht im Paket liegen; --out und --md außerhalb wählen.",
    );
  }
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  if (!options.noMd) {
    await mkdir(dirname(mdPath), { recursive: true });
    await writeFile(mdPath, renderMarkdown(report), "utf8");
  }

  const summary = report.summary;
  console.log(
    `Acceptance: ${summary.passed}/${summary.total} bestanden, ${
      summary.remaining
    } offen · Rebuild ${stateLabel(state)}`,
  );
  console.log(`Bericht: ${outPath}`);
  if (!options.noMd) console.log(`Liste:   ${mdPath}`);
  if (!options.quiet) {
    for (const item of report.criteria) {
      if (item.status === "passed") continue;
      const evidence = (item.evidence ?? [])
        .map((entry) => entry.pointer)
        .join(", ");
      console.log(
        `FAIL ${item.kind ?? "?"} ${item.id} — ${item.next_action} [${
          evidence || "kein Beleg"
        }]`,
      );
    }
  }
  return summary.complete ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error) => fail(error?.stack ?? String(error)),
);

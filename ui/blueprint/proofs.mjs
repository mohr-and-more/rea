#!/usr/bin/env node
/**
 * The negative proofs that travel with the package (spec §10).
 *
 * A package that claims to be fail-closed has to show that it actually refuses
 * defects. Each proof copies the package, changes exactly one place, reseals the
 * manifest (so the change is the only defect) and names the codes the check must
 * report with exit 1. The recipes and expectations ship inside the archive; the
 * checker itself is `npm run blueprint:verify` from the source tree.
 *
 * This module is both the library the tests use and the file the build copies to
 * `audit/mutate.mjs`, so there is one implementation and no drifting copy. It
 * imports only Node built-ins and never reads the clock.
 */

import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const MANIFEST = "MANIFEST.json";
const BLUEPRINT = "blueprint.json";
const LEDGER = "ledger.json";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

const writeJson = async (path, value) =>
  writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");

/** Every regular file below root, sorted by code point like the manifest. */
async function walk(root, prefix = "") {
  const names = [];
  const entries = await readdir(join(root, prefix), { withFileTypes: true });
  for (const entry of entries.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) names.push(...(await walk(root, relative)));
    else if (entry.isFile()) names.push(relative);
  }
  return names;
}

/**
 * Recomputes the manifest's file list and its two derived digests, keeping every
 * declaration. Without this step a mutation would also break the sealed hashes,
 * and the proof would no longer show that the intended check is the one that
 * fires.
 */
async function reseal(root) {
  const manifest = await readJson(join(root, MANIFEST));
  const files = [];
  for (const path of await walk(root)) {
    if (path === MANIFEST) continue;
    const bytes = await readFile(join(root, path));
    files.push({ path, sha256: sha256(bytes), bytes: bytes.length });
  }
  const canonical = files.map(({ path, sha256: hash, bytes }) => ({
    path,
    sha256: hash,
    bytes,
  }));
  manifest.files = files;
  manifest.digests = {
    ...manifest.digests,
    blueprint: files.find((file) => file.path === "BLUEPRINT.md")?.sha256,
    package: sha256(Buffer.from(JSON.stringify(canonical), "utf8")),
  };
  await writeJson(join(root, MANIFEST), manifest);
}

/** Picks the first claim that carries the requested kind of evidence selector. */
function claimWithSelector(blueprint, type) {
  for (const claim of blueprint.claims ?? []) {
    for (const ref of claim.evidence ?? []) {
      if (ref.selector?.type === type) return { claim, ref };
    }
  }
  throw new Error(`the package has no claim with a ${type} selector`);
}

const APPLY = {
  /** A DOM selector that resolves to no node in the packaged DOM. */
  "selector-unresolved": async (root) => {
    const path = join(root, BLUEPRINT);
    const blueprint = await readJson(path);
    const { ref } = claimWithSelector(blueprint, "dom");
    ref.selector = { type: "dom", path: "#audit-missing-node" };
    await writeJson(path, blueprint);
  },

  /** A covered ledger unit disappears; the denominator must not follow it down. */
  "ledger-missing": async (root) => {
    const path = join(root, LEDGER);
    const ledger = await readJson(path);
    // The completeness unit is the falsifier of a derived claim. Removing it
    // would add a second, unrelated `claim.falsifier.missing` defect; keep this
    // proof about the ledger accounting alone.
    const index = ledger.entries.findIndex(
      (entry) =>
        entry.status === "covered" && entry.class !== "capture-completeness",
    );
    if (index < 0) throw new Error("the ledger has no covered entry");
    ledger.entries.splice(index, 1);
    await writeJson(path, ledger);
  },

  /** An extra unit appears; it must be refused instead of growing the ledger. */
  "ledger-extra": async (root) => {
    const path = join(root, LEDGER);
    const ledger = await readJson(path);
    const entry = ledger.entries.find((item) => item.status === "covered");
    if (!entry) throw new Error("the ledger has no covered entry");
    ledger.entries.push({
      ...structuredClone(entry),
      id: `${entry.id}#audit-extra`,
    });
    await writeJson(path, ledger);
  },

  /** A unit moves to another class; the total stays, the distribution does not. */
  "ledger-reclassify": async (root) => {
    const path = join(root, LEDGER);
    const ledger = await readJson(path);
    const classes = (ledger.denominators ?? []).map((item) => item.class);
    const from = classes[0];
    const to = classes.at(-1);
    if (!from || !to || from === to) {
      throw new Error("the ledger needs at least two denominator classes");
    }
    const index = ledger.entries.findIndex((entry) => entry.class === from);
    if (index < 0) throw new Error(`the ledger has no ${from} entry`);
    ledger.entries[index] = {
      ...ledger.entries[index],
      class: to,
      id: `${to}:audit-moved-unit`,
    };
    await writeJson(path, ledger);
  },

  /** The document claims a different ceiling than the manifest declares. */
  "docs-ceiling": async (root) => {
    const path = join(root, "BLUEPRINT.md");
    const text = await readFile(path, "utf8");
    const changed = text.replace(
      /^- \*\*Evidenz-Decke:\*\* (\S+)$/m,
      "- **Evidenz-Decke:** inferred-only",
    );
    if (changed === text) throw new Error("BLUEPRINT.md names no ceiling line");
    await writeFile(path, changed, "utf8");
  },

  /** The document counts one claim more than the package carries. */
  "docs-claim-count": async (root) => {
    const path = join(root, "BLUEPRINT.md");
    const text = await readFile(path, "utf8");
    const changed = text.replace(
      /^- \*\*Behauptungen:\*\* (\d+) gesamt/m,
      (_, total) => `- **Behauptungen:** ${Number(total) + 1} gesamt`,
    );
    if (changed === text) throw new Error("BLUEPRINT.md names no claim count");
    await writeFile(path, changed, "utf8");
  },

  /** One sealed hash no longer matches its file; the seal itself is broken. */
  "manifest-entry-digest": async (root) => {
    const path = join(root, MANIFEST);
    const manifest = await readJson(path);
    const entry = manifest.files.find((file) => file.path === "BLUEPRINT.md");
    if (!entry) throw new Error("the manifest lists no BLUEPRINT.md");
    entry.sha256 = "0".repeat(64);
    await writeJson(path, manifest);
  },

  /** The rebuild loses the heading the start-page criterion checks. */
  "rebuild-criterion": async (root) => {
    const path = join(root, "audit", "rebuild", "surface", "dom.html");
    const text = await readFile(path, "utf8");
    const changed = text.replace("<h1>Shop</h1>", "<h2>Shop</h2>");
    if (changed === text) throw new Error("the rebuild has no h1 Shop heading");
    await writeFile(path, changed, "utf8");
  },
};

/**
 * Every proof: the single defect, the codes it must provoke, and whether the
 * manifest is resealed afterwards (`false` only for the seal-breaking proof).
 */
export const PROOFS = Object.freeze([
  {
    id: "selector-unresolved",
    defect:
      "Ein Claim belegt sich mit einem DOM-Selektor, der im Paket auf keinen Knoten zeigt.",
    expect: { exit: 1, codes: ["claim.evidence.selector_unresolved"] },
    reseal: true,
  },
  {
    id: "ledger-missing",
    defect:
      "Eine gedeckte Ledger-Einheit fehlt; der Nenner bleibt unverändert.",
    expect: {
      exit: 1,
      codes: ["ledger.denominator.mismatch", "ledger.unit.missing"],
    },
    reseal: true,
  },
  {
    id: "ledger-extra",
    defect:
      "Eine zusätzliche Ledger-Einheit taucht auf, ohne den Nenner zu erhöhen.",
    expect: {
      exit: 1,
      codes: ["ledger.denominator.mismatch", "ledger.unit.unexpected"],
    },
    reseal: true,
  },
  {
    id: "ledger-reclassify",
    defect:
      "Die Gesamtzahl bleibt, aber eine Einheit wechselt die Nenner-Kategorie.",
    expect: {
      exit: 1,
      codes: ["ledger.denominator.mismatch", "ledger.unit.reclassified"],
    },
    reseal: true,
  },
  {
    id: "docs-ceiling",
    defect: "BLUEPRINT.md nennt eine andere Evidenz-Decke als das Manifest.",
    expect: {
      exit: 1,
      codes: ["docs.ceiling.mismatch", "render.not_deterministic"],
    },
    reseal: true,
  },
  {
    id: "docs-claim-count",
    defect: "BLUEPRINT.md zählt einen Claim mehr, als das Paket führt.",
    expect: {
      exit: 1,
      codes: ["docs.claim_count.mismatch", "render.not_deterministic"],
    },
    reseal: true,
  },
  {
    id: "manifest-entry-digest",
    defect:
      "Ein Datei-Hash im Manifest passt nicht mehr zu den gepackten Bytes.",
    expect: { exit: 1, codes: ["manifest.hash_mismatch"] },
    reseal: false,
  },
]);

/**
 * Proofs for the fidelity reproducer. They cannot use verifier codes: the
 * mutation is sealed correctly, so the failure has to come from a criterion
 * the reproducer actually executes against the changed rebuild.
 */
export const FIDELITY_PROOFS = Object.freeze([
  {
    id: "rebuild-criterion",
    defect:
      "Der Rebuild stuft die Startseiten-Überschrift von h1 zu h2 herab; das Manifest wird neu gesiegelt.",
    expect: {
      exit: 1,
      criteria: [
        "acceptance.criterion.die-startseite-rendert-mit-denselben-landmarks-b",
      ],
    },
    reseal: true,
  },
]);

const ALL_PROOFS = [...PROOFS, ...FIDELITY_PROOFS];

/** The short table of proofs the package ships next to the mutator. */
export function auditReadme({ scopeLines = [] } = {}) {
  const rows = PROOFS.map(
    (proof) =>
      `| \`${proof.id}\` | ${proof.defect} | ${proof.expect.codes.map((code) => `\`${code}\``).join(", ")} |`,
  );
  const fidelityRows = FIDELITY_PROOFS.map(
    (proof) =>
      `| \`${proof.id}\` | ${proof.defect} | ${proof.expect.criteria.map((criterion) => `\`${criterion}\``).join(", ")} |`,
  );
  return [
    "# Negativbeweise",
    "",
    "Dieses Verzeichnis zeigt, dass das Paket sich selbst widerlegen kann. Jeder",
    "Fall ist genau ein Defekt; die Prüfung muss ihn mit den genannten Codes bzw.",
    "Kriterien und Exit 1 ablehnen. Die Rezepte, Erwartungen und der Prüfer reisen",
    "mit dem Archiv; es gibt keine zweite Implementierung im Quell-Repo.",
    ...(scopeLines.length
      ? [
          "",
          "`fidelity-report.json` ist kein Negativbeweis: es hält den Lauf des",
          "Fidelity-Harness fest. Die separat geprüfte Erklärung steht in",
          "`fidelity-scope.json`. Rebuild und Reproduktion liegen unter `audit/`;",
          "`node audit/scripts/reproduce-fidelity.mjs .` wiederholt den Lauf.",
          "",
          ...scopeLines,
        ]
      : []),
    "",
    "## Selbst prüfen (ohne Repo)",
    "",
    "Der Prüfer reist mit: `audit/scripts/blueprint-verify.mjs` und sein Import-",
    "Abschluss unter `audit/ui/blueprint/` sind byte-identisch zu den Repo-Modulen.",
    "",
    "```sh",
    "node audit/scripts/blueprint-verify.mjs .",
    "```",
    "",
    "## Offline aus dem Transkript prüfen",
    "",
    "`capture/scenario.json` (die Browser-Sequenz), `capture/raw-capture.json`",
    "(die unveränderte Producer-Aufnahme) und `capture/provenance.json` (Ziel,",
    "Zeit, Umgebung und Hashes) liegen im Paket. Der Replay-Runner liest nur",
    "dieses Paket; er braucht kein REA-Repository, keinen Netzwerkzugriff und",
    "kein Playwright.",
    "",
    "```sh",
    "node audit/scripts/replay-verify.mjs .",
    "```",
    "",
    "Der Lauf prüft die Paketintegrität, die Vollständigkeit von Szenario und",
    "Rohaufnahme, den mitgelieferten Routen-Sweep und die Abnahmekriterien, die",
    "sich aus Transkript, gespeichertem DOM und Quellbytes beantworten lassen.",
    "Das Receipt nennt `mode: offline`, Exit-Code und jeden Einzelcheck. Die",
    "Abnahmekriterien prüfen das gespeicherte DOM (normalisiert um Tags,",
    "Kommentare und volatile Fremdzähler) und die aufgezeichneten Requests",
    "(Methode, Pfad und Statuscode derselben Origin). Einen vollständigen",
    "DOM-, Netzwerk- und Storage-Vergleich gegen den heutigen Zielzustand leistet",
    "nur `--live`; `--rebuild` prüft einen neu gerenderten Baum gegen die",
    "Abnahmekriterien und den Routen-Sweep. Statuscodes fremder Hosts (z. B.",
    "GitHub-Rate-Limits) sind kein Rebuild-Defekt. KI-Aufrufe werden über",
    "Provider, Modell, Endpoint, Signale und Streaming verglichen, nie über",
    "Antworttext.",
    "",
    "**Offline belegbar:** die im Transkript beobachteten Requests und",
    "Antworten, die gespeicherte Oberfläche, die mitgelieferte Quellstruktur und",
    "die Routenabdeckung des aufgezeichneten Sweeps.",
    "",
    "**Nicht offline belegbar:** ob das Ziel heute noch gleich antwortet, ob ein",
    "neu gebauter Rebuild im Browser rendert, und ob ein Provider-Aufruf hinter",
    "Proxy, Worker oder Backend stattfindet. Dafür sind die folgenden",
    "optionalen Läufe da; sie laden Playwright und Chromium.",
    "",
    "## Neu gerenderten Rebuild prüfen",
    "",
    "`--rebuild` rendert die gebaute Web-Wurzel in Chromium und vergleicht sie",
    "mit den Abnahmekriterien und dem vollständigen Routen-Sweep. Der Rebuild",
    "muss `index.html` enthalten; der Sweep muss jede Route aus dem",
    "Routen-Inventar im surface-Verzeichnis mit Status 200 und DOM-Hash belegen.",
    "",
    "```sh",
    "node audit/scripts/replay-verify.mjs . --rebuild <web-wurzel> --route-sweep <sweep.json> --receipt rebuild-receipt.json",
    "```",
    "",
    "Ohne `--route-sweep` nutzt der Prüfer den mitgelieferten Routen-Sweep",
    "aus dem Paket. Ein fehlender Sweep bleibt ein Fehler, weil sonst keine Route",
    "als gerendert belegt wäre. `verify-rebuild` ist der entsprechende Einzelprüfer:",
    "",
    "```sh",
    "node audit/scripts/snapshot-home.mjs <web-url> <out-dir>",
    "node audit/scripts/sweep-routes.mjs <web-url> <sweep.json> --package .",
    "node audit/scripts/verify-rebuild.mjs . <web-wurzel> --dom <out-dir>/rendered-home.html --route-sweep <sweep.json>",
    "```",
    "",
    "## Acceptance-first arbeiten",
    "",
    "`acceptance-loop.mjs` macht die Abnahmekriterien zur Arbeitsliste. Es schreibt",
    "`acceptance-status.json` und `ACCEPTANCE-STATUS.md` mit Belegzeiger",
    "(`acceptance.json#/checks/<n>` plus Fixture-Hash) und dem nächsten Schritt.",
    "Ein leerer Rebuild liefert alle Kriterien als Fehler; nach jedem Bauteil",
    "denselben Befehl wiederholen. Exit 0 nur, wenn alle Kriterien bestanden sind.",
    "",
    "```sh",
    "node audit/scripts/acceptance-loop.mjs . <rebuild>",
    "node audit/scripts/acceptance-loop.mjs . <rebuild> --dom <out-dir>/rendered-home.html --route-sweep <sweep.json>",
    "```",
    "",
    "Der Loop ersetzt `verify-rebuild` nicht: er nutzt denselben Harness für einen",
    "vorhandenen Rebuild und behandelt nur den leeren Zustand selbst, damit kein",
    "Paket-DOM als Rebuild-Beleg zählt.",
    "",
    "## Proof-carrying Submission",
    "",
    "Ein Rebuild allein belegt nur, dass Dateien existieren. Für eine externe",
    "Einreichung liefert der Agent zusätzlich `agent-report.json` nach",
    "`schemas/agent-report.schema.json`: Claims, Annahmen und Evidenz mit",
    "relativem Pfad und SHA-256. Der Verifier bindet den Report an das",
    "Manifest, löst jede Evidenz in `package`, `rebuild` oder `submission` auf,",
    "verlangt für genannte Abnahmekriterien `passed` und prüft bei einem",
    "Routen-Inventar den vollständigen Sweep mit Status 200 und DOM-Hash.",
    "",
    "```sh",
    "node audit/scripts/verify-submission.mjs . <rebuild> <submission>/agent-report.json",
    "```",
    "",
    "Ohne `--route-sweep` nutzt der Verifier den im Report genannten Sweep;",
    "`--dom` ersetzt `<rebuild>/index.html`, `--out` den Receipt-Pfad. Exit 0",
    "nur, wenn Paket, Rebuild, Kriterien, Evidenz und Routen-Sweep bestehen.",
    "",
    "## Nur mit einer frischen Live-Aufnahme prüfbar",
    "",
    "`--live <url>` öffnet das gespeicherte Szenario gegen die angegebene URL",
    "und vergleicht DOM, Netzwerk, Storage und Dienst-Inventar mit der",
    "Rohaufnahme. Das ist der einzige Modus, der eine Aussage über den aktuellen",
    "Zielzustand trifft; er braucht Playwright und Chromium und kontaktiert das",
    "Ziel.",
    "",
    "```sh",
    "node audit/scripts/replay-verify.mjs . --live https://ziel.example/ --receipt live-receipt.json",
    "```",
    "",
    "Ein erfolgreicher Offline-Lauf beweist **keine** Live-Gleichheit. Ein",
    "erfolgreicher Live-Lauf beweist **keine** serverseitigen Aufrufe, die der",
    "Browser nicht sieht. `playwright-core` muss für `--rebuild` und `--live`",
    "installiert sein (oder `REA_CHROMIUM_PATH` auf eine Chromium-Binary zeigen).",
    "Das maschinenlesbare Receipt nennt Exit-Code, Modus und jeden Einzelcheck.",
    "",
    "## Einen Defekt nachstellen",
    "",
    "```sh",
    "node audit/mutate.mjs . selector-unresolved ../defekt-kopie",
    "node audit/scripts/blueprint-verify.mjs ../defekt-kopie",
    "```",
    "",
    "Der Mutator kopiert das Paket, ändert eine Stelle und siegelt",
    "`MANIFEST.json` neu — außer beim Fall `manifest-entry-digest`, der genau",
    "diese Siegelung bricht. Exit 0 der Prüfung heißt: das Paket ist unverändert",
    "gültig; jede Mutation endet mit Exit 1.",
    ...(scopeLines.length
      ? [
          "",
          "## Fidelity-Negativbeweis",
          "",
          "`rebuild-criterion` verändert den mitgelieferten Rebuild und siegelt das",
          "Manifest neu. Die Reproduktion muss deshalb an dem genannten Kriterium",
          "scheitern; ein Manifest-Hash-Fehler wäre der falsche Beweis.",
          "",
          "```sh",
          "node audit/mutate.mjs . rebuild-criterion ../defekt-kopie",
          "node audit/scripts/reproduce-fidelity.mjs ../defekt-kopie",
          "```",
          "",
          "| Fall | Defekt | Erwartete fehlgeschlagene Kriterien |",
          "| --- | --- | --- |",
          ...fidelityRows,
        ]
      : []),
    "",
    "## Fälle",
    "",
    "| Fall | Defekt | Erwartete Codes |",
    "| --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

/** The declarative list that ships as `audit/proofs.json`. */
export function proofsDocument({ fidelity = false } = {}) {
  const document = {
    schema: "rea.blueprint.proofs",
    schema_version: 2,
    proofs: PROOFS.map((proof) => ({
      id: proof.id,
      defect: proof.defect,
      expect: {
        exit: proof.expect.exit,
        codes: [...proof.expect.codes],
      },
    })),
  };
  if (fidelity) {
    document.fidelity_proofs = FIDELITY_PROOFS.map((proof) => ({
      id: proof.id,
      defect: proof.defect,
      expect: {
        exit: 1,
        criteria: [...proof.expect.criteria],
      },
    }));
  }
  return document;
}

/**
 * Copies `root` to `out`, applies one proof and reseals the copy. The target may
 * not sit inside the source, because the copy would then contain itself.
 */
export async function mutatePackage({ root, out, proof: id }) {
  const proof = ALL_PROOFS.find((item) => item.id === id);
  if (!proof) {
    throw new Error(
      `unknown proof ${JSON.stringify(id)}; expected one of ${ALL_PROOFS.map((item) => item.id).join(", ")}`,
    );
  }
  const source = resolve(root);
  const target = resolve(out);
  if (target === source || target.startsWith(`${source}${sep}`)) {
    throw new Error(
      "the mutated copy must be written outside the source package",
    );
  }
  await rm(target, { recursive: true, force: true });
  await mkdir(dirname(target), { recursive: true });
  await cp(source, target, { recursive: true });
  await APPLY[id](target);
  if (proof.reseal) await reseal(target);
  return { out: target, proof };
}

const USAGE = `Usage: node audit/mutate.mjs <paket> <fall> <ziel>

Schreibt eine Kopie des Pakets mit genau einem Defekt und nennt die Erwartung,
die die Prüfung dafür melden muss. Fälle: ${ALL_PROOFS.map((proof) => proof.id).join(", ")}`;

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [root, id, out] = process.argv.slice(2);
  if (!root || !id || !out) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(2);
  }
  const result = await mutatePackage({ root, out, proof: id });
  const expectation = result.proof.expect.criteria
    ? `Exit ${result.proof.expect.exit} · Kriterien: ${result.proof.expect.criteria.join(", ")}`
    : `Exit ${result.proof.expect.exit} · ${result.proof.expect.codes.join(", ")}`;
  process.stdout.write(
    `Mutation ${result.proof.id} nach ${result.out} geschrieben.\nErwartet: ${expectation}\n`,
  );
}

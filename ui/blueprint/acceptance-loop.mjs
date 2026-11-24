/**
 * Acceptance-first worklist for a rebuild (spec §9).
 *
 * The fidelity harness already answers every criterion, but its report is a
 * verdict table: an agent that has not built anything yet cannot tell which
 * file or selector a failure is about. This module turns the same checks into
 * a worklist. Every criterion carries the pointer to its rule in
 * `acceptance.json` and to the artifact that is expected to satisfy it, plus a
 * next action derived from the check itself.
 *
 * An empty rebuild is handled here, not by the harness: `verify-rebuild` copies
 * the package's evidence and DOM into its work directory so that an existing
 * rebuild can be measured. For an empty rebuild that fallback would report
 * passes that the rebuild did not earn, so the loop fails all criteria itself.
 */

const STATUSES = ["passed", "failed", "skipped", "unexecutable"];

function fixtureOf(check) {
  return typeof check?.fixture === "string" && check.fixture !== ""
    ? check.fixture
    : null;
}

function requestsOf(check) {
  if (Array.isArray(check?.requests)) return check.requests;
  return check?.request ? [check.request] : [];
}

function selectorsOf(check) {
  if (Array.isArray(check?.selectors)) return check.selectors;
  return check?.selector ? [check.selector] : [];
}

/** Selectors are strings in the acceptance file; keep object support for old fixtures. */
function selectorLabel(selector) {
  if (typeof selector === "string") return selector;
  if (typeof selector?.path === "string") return selector.path;
  return "—";
}

/** HTTP checks point at a transcript request by index, not by a URL field. */
function requestLabel(request) {
  if (!request) return "—";
  const nested = request.request ?? request;
  if (typeof nested.url === "string") return nested.url;
  if (typeof nested.path === "string") return nested.path;
  const index = request.selector?.index ?? nested.selector?.index;
  return Number.isInteger(index) ? `Transkript-Request #${index}` : "—";
}

function pathsOf(check) {
  return Array.isArray(check?.paths) ? check.paths : [];
}

/** One criterion's rule and the artifact that is supposed to carry it. */
export function evidenceForCheck(
  check,
  index,
  { acceptanceSha256 = null, manifestHashes = new Map() } = {},
) {
  const evidence = [
    {
      artifact: "acceptance.json",
      pointer: `acceptance.json#/checks/${index}`,
      sha256: acceptanceSha256,
      role: "rule",
    },
  ];
  const fixture = fixtureOf(check);
  if (fixture) {
    evidence.push({
      artifact: fixture,
      pointer: fixture,
      sha256: manifestHashes.get(fixture) ?? null,
      role: "expected",
    });
  }
  return evidence;
}

/** The check rule with its fixture digests, keyed by criterion id. */
export function buildEvidenceIndex(
  acceptance,
  { acceptanceSha256 = null, manifestHashes = new Map() } = {},
) {
  const index = new Map();
  const checks = Array.isArray(acceptance?.checks) ? acceptance.checks : [];
  checks.forEach((check, position) => {
    index.set(
      check.id,
      evidenceForCheck(check, position, {
        acceptanceSha256,
        manifestHashes:
          manifestHashes instanceof Map ? manifestHashes : new Map(),
      }),
    );
  });
  return index;
}

/** A compact expectation for the console and JSON; the full rule stays linked. */
export function expectedForCheck(check) {
  if (check?.kind === "dom") {
    const selectors = selectorsOf(check);
    return {
      selectors: selectors.length,
      first_selector: selectors.length ? selectorLabel(selectors[0]) : null,
    };
  }
  if (check?.kind === "http") {
    const requests = requestsOf(check);
    return {
      requests: requests.length,
      first_request: requests.length ? requestLabel(requests[0]) : null,
    };
  }
  if (check?.kind === "structure") {
    const paths = pathsOf(check);
    return { paths: paths.length, first_path: paths[0] ?? null };
  }
  return {};
}

/** What the agent has to add or reproduce, phrased as the next concrete step. */
export function nextAction(check) {
  const fixture = fixtureOf(check) ?? "den Beleg";
  if (check?.kind === "dom") {
    const selectors = selectorsOf(check);
    const first = selectors.length ? selectorLabel(selectors[0]) : "—";
    return fixture === "surface/dom.html"
      ? `Erzeuge im Rebuild eine Startseite (index.html), die "surface/dom.html" mit ${selectors.length} Selektor(en) erfüllt; zuerst: ${first}.`
      : `Erzeuge "${fixture}" im Rebuild mit ${selectors.length} Selektor(en); zuerst: ${first}.`;
  }
  if (check?.kind === "http") {
    const requests = requestsOf(check);
    const first = requests.length ? requestLabel(requests[0]) : "—";
    return `Reproduziere ${requests.length} Request(s) aus "${fixture}"; erster: ${first}.`;
  }
  if (check?.kind === "structure") {
    const paths = pathsOf(check);
    return `Lege ${paths.length ? paths.join(", ") : "die Struktur"} im Rebuild an.`;
  }
  return `Prüfe ${check?.kind ?? "das Kriterium"} gegen "${fixture}".`;
}

function emptyDetail(state) {
  return state === "empty"
    ? "Der Rebuild ist leer; keine Datei kann ein Kriterium belegen."
    : "Der Rebuild enthält kein index.html; die Startseite fehlt.";
}

/**
 * Every criterion failed because there is no rebuild to measure. The list is
 * complete on purpose: a filtered worklist would hide criteria the agent has
 * not seen yet.
 */
export function emptyVerdicts(acceptance, evidenceIndex, state = "empty") {
  const checks = Array.isArray(acceptance?.checks) ? acceptance.checks : [];
  const reason = state === "empty" ? "rebuild-empty" : "rebuild-unbuilt";
  return checks.map((check, index) => {
    const evidence = evidenceIndex?.get?.(check.id);
    return {
      id: check.id,
      acceptance_index: index,
      criterion: check.criterion,
      kind: check.kind,
      status: "failed",
      detail: emptyDetail(state),
      reason,
      evidence:
        evidence ?? evidenceForCheck(check, index, { acceptanceSha256: null }),
      expects: expectedForCheck(check),
      next_action: nextAction(check),
    };
  });
}

/** Add rule/artifact pointers to the verdicts produced by `runFidelity`. */
export function decorateVerdicts(report, acceptance, evidenceIndex) {
  const checks = new Map();
  const list = Array.isArray(acceptance?.checks) ? acceptance.checks : [];
  list.forEach((check, index) => {
    checks.set(check.id, { check, index });
  });
  return (Array.isArray(report?.criteria) ? report.criteria : []).map(
    (verdict) => {
      const found = checks.get(verdict.id);
      if (!found) {
        return {
          ...verdict,
          evidence: Array.isArray(verdict.evidence) ? verdict.evidence : [],
          expects: verdict.expects ?? {},
          next_action: "Prüfe den Beleg und den Bericht.",
        };
      }
      return {
        ...verdict,
        acceptance_index: found.index,
        evidence:
          evidenceIndex?.get?.(verdict.id) ??
          evidenceForCheck(found.check, found.index, {
            acceptanceSha256: null,
          }),
        expects: expectedForCheck(found.check),
        next_action: nextAction(found.check),
      };
    },
  );
}

export function summarise(verdicts) {
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  for (const verdict of verdicts) {
    if (Object.hasOwn(counts, verdict.status)) counts[verdict.status] += 1;
  }
  const total = verdicts.length;
  return {
    total,
    ...counts,
    remaining: total - counts.passed,
    complete: total > 0 && counts.passed === total,
  };
}

export function buildReport({
  packageInfo = null,
  rebuild = {},
  state = "empty",
  verdicts = [],
  generatedAt = new Date().toISOString(),
} = {}) {
  return {
    schema: "rea.blueprint.acceptance-loop",
    schema_version: 1,
    generated_at: generatedAt,
    package: packageInfo,
    rebuild: { ...rebuild, state },
    summary: summarise(verdicts),
    criteria: verdicts,
  };
}

function cell(value) {
  return String(value ?? "")
    .replaceAll("|", "\\|")
    .replace(/\s*\n\s*/g, " ");
}

function evidenceText(item) {
  return (Array.isArray(item.evidence) ? item.evidence : [])
    .map((entry) => {
      const hash = entry.sha256 ? ` (${entry.sha256.slice(0, 12)}…)` : "";
      return `${entry.pointer}${hash}`;
    })
    .join("<br>");
}

/** Markdown worklist: open criteria first, passed criteria as the receipt. */
export function renderMarkdown(report) {
  const summary = report?.summary ?? summarise([]);
  const state = report?.rebuild?.state ?? "unknown";
  const lines = [
    "# Acceptance-Status",
    "",
    `Paket: ${report?.package?.id ?? "—"} · Rebuild: ${
      report?.rebuild?.path ?? "—"
    } · Zustand: ${state}`,
    "",
    `**${summary.passed}/${summary.total} bestanden · ${summary.remaining} offen**`,
    "",
  ];
  if (summary.complete) {
    lines.push("Alle Kriterien sind belegt.", "");
  } else {
    lines.push(
      "Offene Kriterien:",
      "",
      "| # | Status | Art | Kriterium | Beleg | Nächster Schritt |",
      "| ---: | --- | --- | --- | --- | --- |",
    );
    (report?.criteria ?? []).forEach((item) => {
      if (item.status === "passed") return;
      lines.push(
        `| ${(item.acceptance_index ?? 0) + 1} | ${cell(item.status)} | ${cell(
          item.kind,
        )} | ${cell(item.criterion)} | ${cell(evidenceText(item))} | ${cell(
          item.next_action,
        )} |`,
      );
    });
    lines.push("");
  }
  const passed = (report?.criteria ?? []).filter(
    (item) => item.status === "passed",
  );
  if (passed.length > 0) {
    lines.push(
      "## Bestanden",
      "",
      "| # | Art | Kriterium | Beleg |",
      "| ---: | --- | --- | --- |",
    );
    (report?.criteria ?? []).forEach((item) => {
      if (item.status !== "passed") return;
      lines.push(
        `| ${(item.acceptance_index ?? 0) + 1} | ${cell(item.kind)} | ${cell(
          item.criterion,
        )} | ${cell(evidenceText(item))} |`,
      );
    });
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

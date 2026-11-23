/**
 * The analysis record: pass one of the claim compiler (spec §7).
 *
 * `toAnalysis` adapts the facts a legacy builder already produced into plain
 * data. It may read the clock and the environment; everything downstream
 * (`compile`) must not. The record keeps facts at their original paths so a
 * reviewer can follow a claim back to the fact it was derived from, and it
 * already separates the three claim kinds:
 *
 * - one `observed` claim per packaged evidence file,
 * - one `observed` claim per captured request and per interactive DOM node, so
 *   the `http`/`dom` acceptance kinds have something to be derived from,
 * - one `observed` claim per packaged verification report, carrying that run's
 *   declared scope and staying outside the ledger denominator,
 * - one `derived` claim per reconstruction step, derived from those observations,
 * - one `assumed` claim per open question, carrying the probe that would resolve it.
 *
 * Each claim is built together with the ledger entry that accounts for it, so an
 * entry id and a `gap:` falsifier cannot drift apart.
 *
 * `analysisDigest` covers the factual content only: `produced_at` stays out of it
 * so two runs over the same input share a blueprint id, and `id` is derived from
 * the digest rather than hashed into it.
 */

import { createHash } from "node:crypto";
import { CEILING_ORDER, CLASS_CEILINGS, resolveCeiling } from "./ceiling.mjs";
import {
  assertUniqueClaimIds,
  claimId,
  makeClaim,
  sortClaims,
} from "./claims.mjs";
import {
  webAssetItems,
  webDomItems,
  webRequestItems,
  webRouteItems,
} from "./denominators/web.mjs";

const DIGEST_FIELDS = [
  "target",
  "ceiling",
  "probes",
  "facts",
  "evidence",
  "ledger",
  "claims",
  "limits",
  "warnings",
  "sources",
];

/** Maps a legacy target kind onto the ceiling matrix. */
function targetClassOf(kind) {
  if (kind === "web") return "web";
  if (kind === "apk") return "apk";
  if (kind === "code") return "source";
  return "document";
}

function compareStrings(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function stripUndefined(value) {
  if (Array.isArray(value)) {
    return value.map(stripUndefined).filter((item) => item !== undefined);
  }
  if (value === null || typeof value !== "object") return value;
  const result = {};
  for (const key of Object.keys(value).sort()) {
    const item = stripUndefined(value[key]);
    if (item !== undefined) result[key] = item;
  }
  return result;
}

/** Canonical JSON: sorted keys, no whitespace. */
export function canonicalJson(value) {
  return JSON.stringify(stripUndefined(value));
}

/** sha256 over the factual content of an analysis, 64 hex. */
export function analysisDigest(analysis) {
  const content = {};
  for (const field of DIGEST_FIELDS) content[field] = analysis?.[field];
  return createHash("sha256").update(canonicalJson(content)).digest("hex");
}

function normaliseEvidence(evidence) {
  if (!Array.isArray(evidence)) return [];
  return evidence
    .filter((entry) => entry && typeof entry.path === "string" && entry.path)
    .map((entry) => ({
      role: entry.role ?? "evidence",
      path: entry.path,
      bytes: Number.isInteger(entry.bytes) ? entry.bytes : null,
      sha256: entry.sha256 ?? null,
      // Keep the derived marker: a derived file ships with the package but is
      // not an observation, so it must not become a claim or rebuild check.
      ...(entry.derived === true ? { derived: true } : {}),
    }))
    .sort((left, right) => compareStrings(left.path, right.path));
}

/**
 * The ceiling a packaged-file claim may carry.
 *
 * A file's presence is a static fact: it can be re-derived from the package, but
 * nothing executed it. Claiming `executed` here would demand a runtime check as
 * its falsifier and leave every web package permanently unclosable.
 */
function staticCeiling(ceiling) {
  return CEILING_ORDER.indexOf(ceiling) > 1 ? "statically-evidenced" : ceiling;
}

function observedUnits(targetClass, ceiling, evidence) {
  return evidence
    .filter((entry) => entry.derived !== true)
    .map((entry) => {
      const entryId = `evidence:${entry.path}`;
      return {
        claim: makeClaim({
          id: claimId(`${targetClass}.evidence`, entry.path),
          statement: `Die Belegdatei ${entry.path} (${entry.role}) liegt im Paket und ist gehasht.`,
          kind: "observed",
          ceiling: staticCeiling(ceiling),
          subject: `/evidence/${entry.path}`,
          evidence: [
            {
              path: entry.path,
              ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
              selector: { type: "whole" },
            },
          ],
          falsifier: `gap:${entryId}`,
          limits: [],
        }),
        entry: {
          id: entryId,
          class: "evidence",
          subject: entry.path,
          source: { path: entry.path, selector: { type: "whole" } },
          status: "covered",
        },
      };
    });
}

/** Caps how many capture items become claims; the rest stay ledger gaps. */
const MAX_OBSERVED_NODES = 1000;

/**
 * `observed` claims for what the capture actually recorded.
 *
 * Each request, interactive DOM node, referenced asset and named route becomes
 * one claim whose evidence selector names exactly the item the ledger enumerates
 * (spec §5). Without them the `http` and `dom` acceptance kinds could never be
 * emitted, and the `request`, `dom-node`, `asset` and `route` denominators could
 * never be covered — the package would carry check kinds that no run can produce.
 *
 * An asset and a route are facts about the packaged recording (the DOM references
 * the file, the capture names the URL), so they carry the static ceiling: their
 * presence is re-derivable from the package, while the `executed` part — that the
 * page answered — stays with the acceptance criterion that replays it.
 */
function webObservationUnits(targetClass, ceiling, facts) {
  const groups = [
    {
      cls: "request",
      items: webRequestItems(facts),
      statement: (item) =>
        `${item.subject} wurde während der Aufnahme aufgezeichnet.`,
      limit: "nur während der Aufnahme ausgelöste Requests",
    },
    {
      cls: "dom-node",
      items: webDomItems(facts),
      statement: (item) =>
        `${item.subject} ist im aufgenommenen DOM vorhanden.`,
      limit: "nur beim Aufnehmen sichtbare interaktive Knoten",
    },
    {
      cls: "asset",
      items: webAssetItems(facts),
      statement: (item) =>
        `${item.subject} wird vom aufgenommenen DOM referenziert.`,
      limit: "nur im DOM referenzierte Assets",
      ceiling: "statically-evidenced",
    },
    {
      cls: "route",
      items: webRouteItems(facts),
      statement: (item) =>
        `${item.subject} ist in der Aufnahme als geladene Seite belegt.`,
      limit: "nur Ziele aufgezeichneter Schritte und statisch gefundene Routen",
      ceiling: "statically-evidenced",
      // A pointer observation has no acceptance kind of its own; the route
      // criterion replays the URLs, so the ledger entry is the falsifier here.
      falsifier: (item) => `gap:route:${item.subject}`,
      evidence: (item) => {
        const refs = [
          { path: item.source.path, selector: { ...item.source.selector } },
        ];
        const match = /^\/routes\/(\d+)$/.exec(String(item.pointer));
        const route = match
          ? facts?.internals?.routes?.[Number(match[1])]
          : null;
        if (route?.render_pointer) {
          refs.push({
            path: "evidence/route-sweep.json",
            selector: { type: "pointer", pointer: route.render_pointer },
          });
        }
        return refs;
      },
    },
  ];
  const units = [];
  // A readable label can lose its distinguishing characters in `claimId`:
  // `200 + 10%` and `200 × 10%` both become `...-200-10`, and `%` alone becomes
  // `...-button`. The subjects stay distinct; only the slug collides. Suffix the
  // later claim deterministically so a real page with such labels can build.
  const usedIds = new Set();
  for (const group of groups) {
    for (const item of group.items.slice(0, MAX_OBSERVED_NODES)) {
      const baseId = claimId(`${targetClass}.${group.cls}`, item.subject);
      let id = baseId;
      for (let occurrence = 2; usedIds.has(id); occurrence += 1) {
        id = `${baseId}-${occurrence}`;
      }
      usedIds.add(id);
      units.push({
        claim: makeClaim({
          id,
          statement: group.statement(item),
          kind: "observed",
          ceiling: group.ceiling ?? ceiling,
          subject: item.pointer,
          evidence: group.evidence
            ? group.evidence(item)
            : [
                {
                  path: item.source.path,
                  selector: { ...item.source.selector },
                },
              ],
          falsifier: group.falsifier
            ? group.falsifier(item)
            : `acceptance.${id}`,
          limits: [group.limit],
        }),
        entry: {
          id: `${group.cls}:${item.subject}`,
          class: group.cls,
          subject: item.subject,
          source: item.source,
          status: "covered",
          claims: [id],
        },
      });
    }
  }
  return units;
}

/**
 * The capture's own completeness verdict, as a derived claim.
 *
 * A producer saying `incomplete` is not the same as a missing package section:
 * `missing_sections: ["events"]` with retained events is explained, while a
 * missing non-event section is a blocking gap. Keeping this distinction in the
 * ledger is what stops an absence claim from being derived from a capture that
 * itself says it is incomplete.
 */
function captureCompletenessUnits(targetClass, ceiling, built, inputs) {
  const completeness = built?.capture?.completeness;
  if (!completeness || typeof completeness !== "object") return [];
  if (inputs.length === 0) return [];
  const status = String(completeness.status || "unknown");
  const missing = (
    Array.isArray(completeness.missing_sections)
      ? completeness.missing_sections
      : []
  ).filter((section) => typeof section === "string" && section);
  const retained = Number.isInteger(built?.behavior?.events?.retained)
    ? built.behavior.events.retained
    : 0;
  const missingWithoutEvents = missing.filter(
    (section) => section.toLowerCase() !== "events",
  );
  const eventsExplained =
    missing.some((section) => section.toLowerCase() === "events") &&
    retained > 0;
  const blocking =
    missingWithoutEvents.length > 0 ||
    (status !== "complete" && retained === 0);
  const pointer = built?.capture?.completeness_pointer || "/completeness";
  const statement = `Die Aufnahme meldet Vollständigkeit "${status}"${
    missing.length ? `; fehlende Abschnitte: ${missing.join(", ")}` : ""
  }; ${retained} Event(s) aufbewahrt.`;
  const id = claimId(`${targetClass}.capture-completeness`, status);
  const subject = "capture completeness";
  const entryId = `capture-completeness:${subject}`;
  return [
    {
      claim: makeClaim({
        id,
        statement,
        kind: "derived",
        ceiling: staticCeiling(ceiling),
        subject: pointer,
        evidence: [
          {
            path: "evidence/web-capture.json",
            selector: { type: "pointer", pointer },
          },
        ],
        derivation: { rule: "capture.completeness", inputs: [...inputs] },
        // The ledger entry resolves whether it is covered or a gap; an
        // acceptance id would point at a check this run never emits.
        falsifier: `gap:${entryId}`,
        limits: [
          blocking
            ? "Die Aufnahme ist für die fehlenden Abschnitte nicht vollständig; eine Abwesenheits- oder Gleichheitsbehauptung ist daraus nicht ableitbar."
            : eventsExplained
              ? "Der Abschnitt `events` fehlt in der Vollständigkeitsangabe, die Events selbst sind aber mit einer positiven Anzahl aufbewahrt."
              : "Die Vollständigkeitsangabe des Producers wird unverändert übernommen.",
        ],
      }),
      entry: {
        id: entryId,
        class: "capture-completeness",
        subject,
        source: {
          path: "evidence/web-capture.json",
          selector: { type: "pointer", pointer },
        },
        status: blocking ? "gap" : "covered",
        claims: [id],
        ...(blocking
          ? {
              gap: {
                id: entryId,
                why: statement,
                action:
                  "Die Aufnahme mit denselben Schritten und längerer Wartezeit wiederholen; fehlende Events durch gezielte Klicks auslösen.",
                blocking: true,
              },
            }
          : {}),
      },
    },
  ];
}

/**
 * Claims for the AI/third-party service inventory.
 *
 * Every call the inventory found becomes a claim that points at its exact
 * entry in `evidence/service-inventory.json`. A known provider is observed (a
 * network call at the run ceiling, a source hit at the static ceiling); an
 * unknown host, a gateway or an unassigned model stays `assumed` with a
 * blocking ledger gap. The absence of AI calls is a derived claim only when the
 * inventory's strict rule (complete capture plus scanned sources) holds;
 * otherwise it is an assumption and a gap, never a silent omission.
 */
function serviceUnits(targetClass, ceiling, built, inputs) {
  const inventory = built?.internals?.services ?? built?.services;
  if (!inventory || !Array.isArray(inventory.calls)) return [];
  const units = [];
  inventory.calls.forEach((call, index) => {
    const pointer = call.pointer || `/calls/${index}`;
    const providerName = call.provider_name || call.host || "unbekannter Host";
    const models = Array.isArray(call.models) ? call.models : [];
    const modelText = models.length
      ? `; Modell: ${models.join(", ")}`
      : "; Modell nicht beobachtet";
    const site =
      call.kind === "network" || call.kind === "outbound"
        ? `${call.method || "GET"} ${call.url}`
        : `${call.file || "unbekannte Datei"}${call.line ? `:${call.line}` : ""}${
            call.function ? ` (${call.function})` : ""
          }`;
    const statement =
      call.kind === "network" || call.kind === "outbound"
        ? `${site} an ${providerName} wurde im Netzverkehr beobachtet${modelText}.`
        : `${providerName} wird in ${site} referenziert${modelText}.`;
    const assumed = call.assumed === true || !call.provider;
    const subject = `${call.kind}:${call.host || call.file || "unknown"}:${
      call.method || "GET"
    }:${call.url || call.line || 0}:${index}`;
    const entryId = `service-call:${subject}`;
    const id = claimId(`${targetClass}.service-call`, subject);
    const evidence = [
      {
        path: "evidence/service-inventory.json",
        selector: { type: "pointer", pointer },
      },
    ];
    if (assumed) {
      const why = call.host
        ? `${providerName} (${call.host}) ist keinem bekannten Anbieter zugeordnet; Zielprovider und Modell sind nicht belegt.`
        : `Die Modellkennung ${call.model || models.join(", ") || "(unbekannt)"} ist keinem Anbieter zugeordnet.`;
      units.push({
        claim: makeClaim({
          id,
          statement: `${statement} Der Anbieter ist nicht belegt.`,
          kind: "assumed",
          ceiling: "inferred-only",
          subject: pointer,
          evidence,
          assumption: {
            statement,
            impact: why,
            resolution:
              "Antwortinhalt, Quelltext und Anbieter-Dokumentation prüfen und Host beziehungsweise Modell im Inventar nachtragen.",
          },
          falsifier: `gap:${entryId}`,
          limits: [
            "Host oder Modell ist nicht klassifiziert; die Aussage bleibt eine Annahme.",
          ],
        }),
        entry: {
          id: entryId,
          class: "service-call",
          subject,
          source: evidence[0],
          status: "gap",
          claims: [id],
          gap: {
            id: entryId,
            why,
            action:
              "Antwortinhalt, Quelltext und Anbieter-Dokumentation prüfen und Host beziehungsweise Modell im Inventar nachtragen.",
            blocking: true,
          },
        },
      });
      return;
    }
    // The inventory is recorded evidence, not a re-executable check: the
    // rebuild has no live provider call to replay. Keep the claim observed at
    // the static ceiling instead of attaching an unrelated acceptance check.
    const observedCeiling = staticCeiling(ceiling);
    units.push({
      claim: makeClaim({
        id,
        statement,
        kind: "observed",
        ceiling: observedCeiling,
        subject: pointer,
        evidence,
        falsifier: `gap:${entryId}`,
        limits: [
          call.kind === "network" || call.kind === "outbound"
            ? "Nur der beobachtete Aufruf; Annahme, Antwort und Modellwahl des Anbieters sind damit nicht belegt."
            : "Nur statisch im Quelltext belegt, nicht im Netzverkehr beobachtet.",
        ],
      }),
      entry: {
        id: entryId,
        class: "service-call",
        subject,
        source: evidence[0],
        status: "covered",
        claims: [id],
      },
    });
  });

  const absence = inventory.absence;
  if (absence && Number(absence.ai_calls) === 0) {
    const subject = "ai";
    const entryId = `service-absence:${subject}`;
    const id = claimId(`${targetClass}.service-absence`, subject);
    const absenceState =
      typeof absence.status === "string"
        ? absence.status
        : absence.confirmed
          ? "observed-absent"
          : "unknown";
    const evidence = [
      {
        path: "evidence/service-inventory.json",
        selector: { type: "pointer", pointer: "/absence" },
      },
    ];
    const target = built?.target?.url || built?.target?.input || "der Homepage";
    const scope = `Begrenzte Negativaussage der Homepage-Aufnahme (${target}); kein vollständiger KI-Nachweis.`;
    const scopedWhy = /begrenzte Negativaussage der Homepage-Aufnahme/i.test(
      absence.why,
    )
      ? absence.why
      : `${scope} ${absence.why}`;
    const statement = `KI-/LLM-Aufrufe: ${absenceState}. ${
      absence.confirmed
        ? "Keine in der Homepage-Aufnahme belegt"
        : "Nicht belegt"
    }. ${absenceState === "observed-absent" && absence.confirmed ? scopedWhy : absence.why}`;
    if (absenceState === "observed-absent") {
      units.push({
        claim: makeClaim({
          id,
          statement,
          kind: "derived",
          ceiling: staticCeiling(ceiling),
          subject: "/absence",
          evidence,
          derivation: { rule: "services.absence", inputs: [...inputs] },
          falsifier: `gap:${entryId}`,
          limits: [
            "Begrenzte Negativaussage der Homepage-Aufnahme: Die Abwesenheit gilt nur für die Homepage-Aufnahme, die dabei beobachteten Requests und die gescannten Quellen; kein vollständiger KI-Nachweis. Andere Seiten, spätere Navigationen und ungescannte Skripte sind nicht abgedeckt.",
            "Der Routen-Sweep prüft das Rendern der Seiten, nicht deren KI-Verkehr. Serverseitige Provider-Aufrufe hinter Proxy, Worker oder Backend bleiben unobserved und sind kein Teil dieser Negativaussage.",
          ],
        }),
        entry: {
          id: entryId,
          class: "service-absence",
          subject,
          source: evidence[0],
          status: "covered",
          claims: [id],
        },
      });
    } else {
      units.push({
        claim: makeClaim({
          id,
          statement,
          kind: "assumed",
          ceiling: "inferred-only",
          subject: "/absence",
          evidence,
          assumption: {
            statement: `Der Status der KI-Abwesenheit ist ${absenceState}, nicht observed-absent; ob die Zielseite KI-Dienste aufruft, ist nicht belegt.`,
            impact: absence.why,
            resolution:
              "Aufnahme vollständig wiederholen (alle Abschnitte, Events und Skripte) und das Dienst-Inventar neu erzeugen.",
          },
          falsifier: `gap:${entryId}`,
          limits: [
            "Die Abwesenheit ist nicht belegt; die Lücke bleibt blockierend statt als Erfolg zu gelten.",
            "Die Lücke nennt nur die nicht abgedeckten Nenner; serverseitige Provider-Aufrufe bleiben zusätzlich unobserved.",
          ],
        }),
        entry: {
          id: entryId,
          class: "service-absence",
          subject,
          source: evidence[0],
          status: "gap",
          claims: [id],
          gap: {
            id: entryId,
            why: absence.why,
            action:
              "Aufnahme vollständig wiederholen (alle Abschnitte, Events und Skripte) und das Dienst-Inventar neu erzeugen.",
            blocking: true,
          },
        },
      });
    }
  }
  return units;
}

/**
 * Claims for the live Worker negotiation probe.
 *
 * A successful check is an executed observation of the live origin. A failed
 * check is not quietly dropped: it stays an `assumed` claim with a blocking
 * ledger gap, and the O1 question remains open in the builder.
 */
/**
 * The measured pixel comparison as a claim.
 *
 * An exact run outside a measured mask is an executed observation. A missing
 * mask or a non-zero diff stays an `assumed` claim with a blocking gap: the
 * O2 question must not disappear because a comparison was merely attempted.
 */
/**
 * The browser sweep as one claim: every route in the inventory was rendered in
 * the served build, not merely listed in a static route file.
 */
function routeSweepUnits(targetClass, ceiling, built) {
  const sweep = built?.internals?.route_sweep;
  if (!sweep) return [];
  const total = Number(sweep.summary?.total ?? 0);
  const ok = Number(sweep.summary?.ok ?? 0);
  const failed = Number(sweep.summary?.failed ?? total - ok);
  const complete = total > 0 && ok === total && failed === 0;
  const subject = "all routes";
  const entryId = `route-sweep:${subject}`;
  const id = claimId(
    `${targetClass}.route-sweep`,
    complete ? "all" : "incomplete",
  );
  const evidence = [
    {
      path: "evidence/route-sweep.json",
      selector: { type: "pointer", pointer: "/summary" },
    },
  ];
  if (complete) {
    return [
      {
        claim: makeClaim({
          id,
          statement: `${ok}/${total} Routen wurden im Browser gegen ${sweep.base || "den Rebuild"} gerendert; jede Route lieferte Status 200 und ein DOM.`,
          kind: "observed",
          ceiling: "statically-evidenced",
          subject: "/summary",
          evidence,
          falsifier: `gap:${entryId}`,
          limits: [
            "Der Sweep prüft Status, Titel, H1 und DOM-Hash; er belegt keine Interaktionen, Authentifizierung oder weitere Viewports.",
          ],
        }),
        entry: {
          id: entryId,
          class: "route-sweep",
          subject,
          source: evidence[0],
          status: "covered",
          claims: [id],
        },
      },
    ];
  }
  const why = `${ok}/${total} Routen wurden gerendert, ${failed} scheiterten; ein vollständiger Routenbeweis liegt nicht vor.`;
  return [
    {
      claim: makeClaim({
        id,
        statement: why,
        kind: "assumed",
        ceiling: "inferred-only",
        subject: "/summary",
        evidence,
        assumption: {
          statement: "Jede Route rendert im Rebuild.",
          impact: why,
          resolution:
            "Den Rebuild starten, den Sweep wiederholen und jede fehlgeschlagene Route einzeln reparieren.",
        },
        falsifier: `gap:${entryId}`,
        limits: [
          "Die fehlenden Renders sind belegt; die Vollständigkeit ist es nicht.",
        ],
      }),
      entry: {
        id: entryId,
        class: "route-sweep",
        subject,
        source: evidence[0],
        status: "gap",
        claims: [id],
        gap: {
          id: entryId,
          why,
          action:
            "Den Rebuild starten, den Sweep wiederholen und jede fehlgeschlagene Route einzeln reparieren.",
          blocking: true,
        },
      },
    },
  ];
}

function pixelUnits(targetClass, ceiling, built) {
  const record = built?.internals?.visual?.pixel_diff;
  if (!record) return [];
  const diff = record.diff;
  const mask = record.mask?.rect;
  const exact = diff?.exact === true && Boolean(mask);
  const subject = "visual pixels";
  const entryId = `visual-pixels:${subject}`;
  const id = claimId(
    `${targetClass}.visual-pixels`,
    exact ? "exact" : "different",
  );
  const evidence = [
    {
      path: "evidence/pixel-diff.json",
      selector: { type: "pointer", pointer: "/diff" },
    },
  ];
  const maskText = mask
    ? `(${mask.x},${mask.y},${mask.width},${mask.height})`
    : "(nicht gemessen)";
  if (exact) {
    return [
      {
        claim: makeClaim({
          id,
          statement: `Der Rebuild-Screenshot ${record.rebuild?.screenshot || "?"} stimmt mit der Referenz ${record.reference?.path || "?"} überein: ${diff.differing} abweichende Pixel außerhalb der gemessenen Maske ${maskText}; ${diff.masked} Pixel maskiert.`,
          kind: "observed",
          ceiling: "statically-evidenced",
          subject: "/diff",
          evidence,
          falsifier: `gap:${entryId}`,
          limits: [
            "Gilt für 1280x900, DPR 1, de-DE, Europe/Berlin und den eingefrorenen reduced-motion-Zustand; andere Viewports und Interaktionen sind nicht belegt.",
          ],
        }),
        entry: {
          id: entryId,
          class: "visual-pixels",
          subject,
          source: evidence[0],
          status: "covered",
          claims: [id],
        },
      },
    ];
  }
  const why = !mask
    ? `Die Maske wurde nicht gemessen: ${record.why || record.verdict || "unbekannt"}.`
    : `Der Pixel-Vergleich ist nicht exakt: ${diff?.differing ?? "?"} abweichende Pixel, bbox ${JSON.stringify(diff?.bbox ?? null)}, Maske ${maskText}.`;
  return [
    {
      claim: makeClaim({
        id,
        statement: `Der Pixel-Vergleich ist nicht exakt. ${why}`,
        kind: "assumed",
        ceiling: "inferred-only",
        subject: "/diff",
        evidence,
        assumption: {
          statement: "Die visuelle Gleichheit ist nicht belegt.",
          impact: why,
          resolution:
            "Den Rebuild im selben Szenario rendern, die Maske messen und den Pixel-Diff wiederholen.",
        },
        falsifier: `gap:${entryId}`,
        limits: ["Die Abweichung ist belegt; die Gleichheit ist nicht belegt."],
      }),
      entry: {
        id: entryId,
        class: "visual-pixels",
        subject,
        source: evidence[0],
        status: "gap",
        claims: [id],
        gap: {
          id: entryId,
          why,
          action:
            "Den Rebuild im selben Szenario rendern, die Maske messen und den Pixel-Diff wiederholen.",
          blocking: true,
        },
      },
    },
  ];
}

function workerNegotiationUnits(targetClass, ceiling, built) {
  const probe = built?.internals?.worker_negotiation;
  if (!probe || !Array.isArray(probe.checks)) return [];
  return probe.checks.map((check, index) => {
    const subject = String(check.id || `check-${index + 1}`);
    const entryId = `worker-negotiation:${subject}`;
    const id = claimId(`${targetClass}.worker-negotiation`, subject);
    const pointer = `/checks/${index}`;
    const evidence = [
      {
        path: "evidence/worker-negotiation.json",
        selector: { type: "pointer", pointer },
      },
    ];
    const statement = `${check.method || "GET"} ${check.path || "/"} mit Accept: ${
      check.accept || "(nicht gesetzt)"
    } → ${check.status ?? "Fehler"}${
      check.contentType ? `, ${check.contentType}` : ""
    }${check.vary ? `, Vary: ${check.vary}` : ""}${
      check.link ? `, Link: ${check.link}` : ""
    }${check.redirected ? ` (Weiterleitung nach ${check.finalUrl})` : ""}.`;
    if (check.ok === true) {
      return {
        claim: makeClaim({
          id,
          statement,
          kind: "observed",
          ceiling: "statically-evidenced",
          subject: pointer,
          evidence,
          falsifier: `gap:${entryId}`,
          limits: [
            "Live-Antwort des Origins; eine lokale workerd-Ausführung mit dem ASSETS-Binding ist damit nicht bewiesen.",
          ],
        }),
        entry: {
          id: entryId,
          class: "worker-negotiation",
          subject,
          source: evidence[0],
          status: "covered",
          claims: [id],
        },
      };
    }
    const why = check.error
      ? `Die Probe scheiterte: ${check.error}.`
      : `Die Antwort erfüllt den Quellvertrag nicht: Status ${
          check.status ?? "?"
        }, Content-Type ${check.contentType || "(leer)"}${
          check.vary ? `, Vary ${check.vary}` : ""
        }${check.contentRange ? `, Content-Range ${check.contentRange}` : ""}.`;
    return {
      claim: makeClaim({
        id,
        statement: `${statement} ${why}`,
        kind: "assumed",
        ceiling: "inferred-only",
        subject: pointer,
        evidence,
        assumption: {
          statement,
          impact: why,
          resolution:
            "Die Live-Probe erneut ausführen und die Abweichung im Worker oder in der Erwartung korrigieren.",
        },
        falsifier: `gap:${entryId}`,
        limits: [
          "Die Abweichung ist belegt; der Quellvertrag ist damit nicht erfüllt.",
        ],
      }),
      entry: {
        id: entryId,
        class: "worker-negotiation",
        subject,
        source: evidence[0],
        status: "gap",
        claims: [id],
        gap: {
          id: entryId,
          why,
          action:
            "Die Live-Probe erneut ausführen und die Abweichung im Worker oder in der Erwartung korrigieren.",
          blocking: true,
        },
      },
    };
  });
}

function derivedUnits(targetClass, ceiling, reconstruction, inputs) {
  if (inputs.length === 0) return [];
  return reconstruction.map((step, index) => {
    const subject = String(step.step ?? index + 1);
    const entryId = `step:${subject}`;
    const title = String(step.title ?? "").trim();
    return {
      claim: makeClaim({
        id: claimId(
          `${targetClass}.reconstruction`,
          subject,
          ...(title ? [title] : []),
        ),
        statement: `Schritt ${subject} (${title || "ohne Titel"}): ${step.goal}`,
        kind: "derived",
        ceiling,
        subject: `/reconstruction/${index}`,
        evidence: [],
        derivation: { rule: "reconstruction.step", inputs: [...inputs] },
        falsifier: `gap:${entryId}`,
        limits: [],
      }),
      entry: {
        id: entryId,
        class: "step",
        subject,
        status: "covered",
      },
    };
  });
}

function assumedUnits(targetClass, openQuestions) {
  return openQuestions.map((item, index) => {
    const subject = String(item.id ?? index + 1);
    const entryId = `open-question:${subject}`;
    return {
      claim: makeClaim({
        id: claimId(`${targetClass}.open-question`, subject),
        statement: item.question,
        kind: "assumed",
        ceiling: "inferred-only",
        subject: `/open_questions/${index}`,
        evidence: [],
        assumption: {
          statement: item.question,
          impact: item.why,
          resolution: item.how,
        },
        falsifier: `gap:${entryId}`,
        limits: [],
      }),
      entry: {
        id: entryId,
        class: "open-question",
        subject,
        status: "gap",
        gap: {
          id: entryId,
          why: item.why,
          action: item.how,
          blocking: true,
        },
      },
    };
  });
}

/**
 * Claims about a verification run the caller already executed.
 *
 * The run is `observed` at the `executed` ceiling and its packaged report is the
 * evidence. It adds no ledger entry — re-verifying the package adds no route or
 * node to the denominator — and `audit_claims` is not a `DIGEST_FIELDS` member,
 * so packaging a report cannot change the package id it names.
 */
function auditClaims(audit) {
  return (audit ?? []).map((entry) =>
    makeClaim({
      id: claimId(entry.id),
      statement: entry.statement,
      kind: "observed",
      ceiling: "executed",
      subject: `/${entry.path}`,
      evidence: [
        {
          path: entry.path,
          sha256: entry.sha256,
          selector: { type: "whole" },
        },
      ],
      falsifier: entry.falsifier,
      limits: entry.limits,
    }),
  );
}

/** The run ceiling: what the operator asked for, lowered to what probes prove. */
function runCeiling(targetClass, ctx) {
  const permitted = CLASS_CEILINGS[targetClass] ?? CLASS_CEILINGS.document;
  const requested =
    ctx.requestedCeiling ??
    CEILING_ORDER.filter((entry) => permitted.includes(entry)).at(-1);
  return resolveCeiling({
    targetClass,
    requested,
    probes: ctx.probes ?? [],
  });
}

function probesOf(ctx) {
  return (ctx.probes ?? []).map((probe) =>
    typeof probe === "string"
      ? { id: probe, tags: [probe] }
      : { id: probe.id ?? "(anonymous)", tags: [...(probe.tags ?? [])] },
  );
}

function factsOf(built, reconstruction, openQuestions) {
  return {
    surface: built?.surface ?? {},
    behavior: built?.behavior ?? {},
    internals: built?.internals ?? {},
    data: built?.data ?? {},
    dependencies: built?.dependencies ?? [],
    capture_completeness: built?.capture?.completeness ?? null,
    capture_limits: built?.capture?.limitations ?? [],
    services: built?.internals?.services ?? built?.services ?? null,
    route_sweep: built?.internals?.route_sweep ?? null,
    worker_negotiation: built?.internals?.worker_negotiation ?? null,
    visual: built?.internals?.visual ?? null,
    coverage: built?.coverage ?? [],
    reconstruction,
    acceptance: built?.acceptance ?? [],
    open_questions: openQuestions,
  };
}

/** Every claim unit of the run, each paired with the entry that accounts for it. */
function unitsOf({
  targetClass,
  ceiling,
  built,
  evidence,
  reconstruction,
  openQuestions,
}) {
  const evidenceUnits = observedUnits(targetClass, ceiling, evidence);
  const captureUnits =
    targetClass === "web"
      ? webObservationUnits(targetClass, ceiling, built)
      : [];
  const completenessUnits =
    targetClass === "web"
      ? captureCompletenessUnits(
          targetClass,
          ceiling,
          built,
          [...evidenceUnits, ...captureUnits].map((unit) => unit.claim.id),
        )
      : [];
  const routeSweepClaims =
    targetClass === "web" ? routeSweepUnits(targetClass, ceiling, built) : [];
  const pixelClaims =
    targetClass === "web" ? pixelUnits(targetClass, ceiling, built) : [];
  const workerClaims =
    targetClass === "web"
      ? workerNegotiationUnits(targetClass, ceiling, built)
      : [];
  const serviceClaims =
    targetClass === "web"
      ? serviceUnits(
          targetClass,
          ceiling,
          built,
          [...evidenceUnits, ...completenessUnits].map((unit) => unit.claim.id),
        )
      : [];
  const derived = derivedUnits(
    targetClass,
    ceiling,
    reconstruction,
    evidenceUnits.map((unit) => unit.claim.id),
  );
  const assumed = assumedUnits(targetClass, openQuestions);
  return [
    ...evidenceUnits,
    ...captureUnits,
    ...completenessUnits,
    ...routeSweepClaims,
    ...pixelClaims,
    ...workerClaims,
    ...serviceClaims,
    ...derived,
    ...assumed,
  ];
}

/**
 * Adapts a legacy `built` record into an `Analysis`.
 *
 * `ctx` is the studio context: kind, target, probes, evidence, warnings, limits,
 * open questions and the time the run was produced.
 */
export function toAnalysis(built, ctx = {}) {
  const kind = ctx.kind ?? built?.target?.kind ?? "generic";
  const targetClass = targetClassOf(kind);
  const ceiling = runCeiling(targetClass, ctx);
  const evidence = normaliseEvidence(ctx.evidence);
  const reconstruction = Array.isArray(built?.reconstruction)
    ? built.reconstruction
    : [];
  const openQuestions = Array.isArray(ctx.openQuestions)
    ? ctx.openQuestions
    : [];
  const units = unitsOf({
    targetClass,
    ceiling: ceiling.ceiling,
    built,
    evidence,
    reconstruction,
    openQuestions,
  });
  const claims = sortClaims(units.map((unit) => unit.claim));
  assertUniqueClaimIds(claims);

  const analysis = {
    target: built?.target ?? {
      kind,
      input: ctx.target ?? "",
      name: ctx.target ?? "",
    },
    ceiling,
    probes: probesOf(ctx),
    facts: factsOf(built, reconstruction, openQuestions),
    evidence,
    ledger: units
      .map((unit) => ({ ...unit.entry, claims: [unit.claim.id] }))
      .sort((left, right) => compareStrings(left.id, right.id)),
    claims,
    // Kept out of `claims` on purpose: the digest covers the artifact evidence,
    // and the audit claim is merged back in by `compile` after the id is fixed.
    audit_claims: sortClaims(auditClaims(ctx.audit)),
    limits: Array.isArray(ctx.limits) ? [...ctx.limits] : [],
    warnings: Array.isArray(ctx.warnings) ? [...ctx.warnings] : [],
    sources: Array.isArray(ctx.sources) ? [...ctx.sources] : [],
    produced_at: ctx.producedAt ?? null,
  };
  analysis.id = `an-${analysisDigest(analysis).slice(0, 16)}`;
  return analysis;
}

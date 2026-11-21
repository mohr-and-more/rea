/**
 * Coverage denominator for a captured web session (spec §6, Task 10).
 *
 * The denominator answers "what should this run have looked at?" from the facts
 * themselves — routes the static analysis found, interactive DOM nodes, observed
 * requests and referenced assets — never from a completeness report, which only
 * says what someone thought to check.
 *
 * Every enumerated item becomes one ledger entry. An item is `covered` only when
 * a claim carries an evidence selector that names exactly that item; otherwise it
 * is a gap with the action that would close it. That keeps a package from looking
 * closed because it happened to observe something else.
 */

const ROUTE_SOURCE = "evidence/web-analysis.json";
const CAPTURE_SOURCE = "evidence/web-capture.json";
const DOM_SOURCE = "surface/dom.html";

/**
 * The evidence paths the web classes are enumerated from.
 *
 * `toAnalysis` uses the same constants when it turns an enumerated item into an
 * `observed` claim, so a claim and its ledger entry cannot name different files.
 */
export const WEB_EVIDENCE = Object.freeze({
  analysis: ROUTE_SOURCE,
  capture: CAPTURE_SOURCE,
  dom: DOM_SOURCE,
});

function compareStrings(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * Two captured items can share a display subject: a polled URL, two buttons
 * with the same label, the same asset referenced twice. The subject is also the
 * claim and ledger identity, so a repeat gets an occurrence suffix instead of
 * silently colliding with its sibling.
 */
function uniqueSubjects(items) {
  const seen = new Map();
  return items.map((item) => {
    const occurrence = (seen.get(item.subject) || 0) + 1;
    seen.set(item.subject, occurrence);
    return occurrence === 1
      ? item
      : { ...item, subject: `${item.subject} #${occurrence}` };
  });
}

/**
 * Routes the run can name: statically found routes plus the targets the capture
 * actually visited. Without the second source a capture-only run would declare a
 * route denominator of zero although its steps name every page it loaded.
 */
function routeItems(facts) {
  const staticRoutes = asArray(facts?.internals?.routes).map(
    (route, index) => {
      // The producer records where the route really sits in the packaged
      // analysis. A bare `/routes/N` points at no file in an evidence envelope.
      const pointer = route.pointer || `/routes/${index}`;
      return {
        subject: `${route.method || "GET"} ${route.path || route.pattern || route.route || index}`,
        pointer,
        source: {
          path: ROUTE_SOURCE,
          selector: { type: "pointer", pointer },
        },
      };
    },
  );
  // Every route selector has to resolve in a file the package really ships, so
  // each item cites the capture entry that records the URL: `/url`,
  // `/final_url` and `/steps/<i>/after_url` are the capture's own keys. A
  // separately recorded history is not enumerated; the blind spot says why.
  const steps = asArray(facts?.behavior?.steps)
    .map((step, index) => {
      if (!step?.after_url) return null;
      const pointer = step.after_url_pointer || `/steps/${index}/after_url`;
      return {
        subject: `GET ${step.after_url}`,
        pointer,
        source: {
          path: CAPTURE_SOURCE,
          selector: { type: "pointer", pointer },
        },
      };
    })
    .filter(Boolean);
  // The captured start and landing URL are routes the run really loaded, so a
  // capture without steps still names at least the page it was taken on.
  const pages = [
    [facts?.surface?.url_pointer || "/url", facts?.surface?.url],
    [
      facts?.surface?.final_url_pointer || "/final_url",
      facts?.surface?.final_url,
    ],
  ]
    .filter(([, url]) => url)
    .map(([pointer, url]) => ({
      subject: `GET ${url}`,
      pointer,
      source: {
        path: CAPTURE_SOURCE,
        selector: { type: "pointer", pointer },
      },
    }));
  const seen = new Set();
  // Steps name the same URLs as the page fields but cite the navigation that
  // really recorded them. They come first so the dedupe keeps the stronger
  // pointer; pages only fill a capture without steps.
  return [...staticRoutes, ...steps, ...pages].filter((item) => {
    if (seen.has(item.subject)) return false;
    seen.add(item.subject);
    return true;
  });
}

/** One DOM item; `pointer` is the claim subject, the selector names the node. */
function domItem(subject, selector, pointer) {
  return {
    subject,
    pointer,
    source: { path: DOM_SOURCE, selector: { type: "dom", path: selector } },
  };
}

function buttonItems(surface) {
  return asArray(surface.buttons).map((button, index) => {
    const label = button.label || button.text || "";
    return domItem(
      button.id
        ? `button#${button.id}`
        : `button:${label || "ohne Text"}`,
      button.id ? `#${button.id}` : label ? `button:${label}` : "button",
      `/surface/buttons/${index}`,
    );
  });
}

function inputItems(surface) {
  return asArray(surface.inputs).map((input, index) => {
    const selector = `${input.tag || "input"}${input.name ? `[name=${input.name}]` : ""}`;
    return domItem(
      `<${input.tag || "input"}>${input.name ? `[name=${input.name}]` : ""}`,
      selector,
      `/surface/inputs/${index}`,
    );
  });
}

function formItems(surface) {
  return asArray(surface.forms).map((form, index) =>
    domItem(
      `form:${String(form.method || "get").toLowerCase()} ${form.action || "current"}`,
      `form[action="${form.action || ""}"]`,
      `/surface/forms/${index}`,
    ),
  );
}

function linkItems(surface) {
  return asArray(surface.links).map((link, index) =>
    domItem(
      `link:${link.href || ""}`,
      `a[href="${link.href || ""}"]`,
      `/surface/links/${index}`,
    ),
  );
}

function domItems(facts) {
  const surface = facts?.surface ?? {};
  return uniqueSubjects([
    ...buttonItems(surface),
    ...inputItems(surface),
    ...formItems(surface),
    ...linkItems(surface),
  ]);
}

function requestItems(facts) {
  return uniqueSubjects(
    asArray(facts?.behavior?.network?.requests).map((request, index) => ({
      subject: `${request.method || "GET"} ${request.url || request.path || index}`,
      pointer: `/behavior/network/requests/${index}`,
      source: {
        path: CAPTURE_SOURCE,
        selector: { type: "request", index },
      },
    })),
  );
}

function assetItems(facts) {
  const surface = facts?.surface ?? {};
  const items = [];
  for (const image of asArray(surface.images)) {
    items.push({
      subject: `image:${image.src || ""}`,
      source: {
        path: DOM_SOURCE,
        selector: { type: "dom", path: `img[src="${image.src || ""}"]` },
      },
    });
  }
  for (const script of asArray(surface.scripts)) {
    items.push({
      subject: `script:${script.src || ""}`,
      source: {
        path: DOM_SOURCE,
        selector: { type: "dom", path: `script[src="${script.src || ""}"]` },
      },
    });
  }
  for (const stylesheet of asArray(surface.stylesheets)) {
    items.push({
      subject: `stylesheet:${stylesheet.href || stylesheet.src || ""}`,
      source: {
        path: DOM_SOURCE,
        selector: {
          type: "dom",
          path: `link[href="${stylesheet.href || stylesheet.src || ""}"]`,
        },
      },
    });
  }
  return uniqueSubjects(items);
}

const BLIND_SPOTS = {
  asset: [
    "Nur im DOM referenzierte Assets; per CSS oder JavaScript nachgeladene Dateien fehlen.",
  ],
  "dom-node": [
    "Nur beim Aufnehmen sichtbare interaktive Knoten; nachgeladene Dialoge und Menüs fehlen.",
  ],
  request: [
    "Nur während der Aufnahme ausgelöste Requests; periodische Aufrufe und Fehlerpfade fehlen.",
  ],
  route: [
    "Routen, die erst zur Laufzeit aus einer Zeichenkette entstehen, lassen sich statisch nicht enumerieren.",
    "Ein separat erfasster Verlauf (history) wird hier nicht als eigene Route gezählt; belegt sind die Ziele der aufgezeichneten Schritte und die statisch gefundenen Routen.",
  ],
};

const ENUMERATORS = {
  asset: assetItems,
  "dom-node": domItems,
  request: requestItems,
  route: routeItems,
};

function enumerate(analysis, cls) {
  return ENUMERATORS[cls](analysis?.facts ?? {});
}

/** Every captured request, in capture order, with its selector. */
export function webRequestItems(facts) {
  return requestItems(facts ?? {});
}

/** Every asset the captured DOM references, with its DOM selector. */
export function webAssetItems(facts) {
  return assetItems(facts ?? {});
}

/** Every route the capture names, with the pointer that records it. */
export function webRouteItems(facts) {
  return routeItems(facts ?? {});
}

/** Every interactive DOM node the capture recorded, with its selector. */
export function webDomItems(facts) {
  return domItems(facts ?? {});
}

/**
 * Why a class has nothing to enumerate in this capture.
 *
 * A zero denominator is not "covered"; the class is recorded as `out_of_scope`
 * with this reason so the package says why it has no items instead of dividing
 * by zero or pretending the class does not exist.
 */
const EMPTY_REASON = {
  asset:
    "Die Aufnahme referenziert keine Asset-Knoten (img, script, link); eine Aufnahme mit Assets füllt diesen Nenner.",
  "dom-node":
    "Die Aufnahme enthält keinen interaktiven DOM-Knoten; eine Aufnahme mit Bedienelementen füllt diesen Nenner.",
  request:
    "Die Aufnahme enthält keinen Netzwerk-Request; eine Aufnahme mit Requests füllt diesen Nenner.",
  route:
    "Die Aufnahme nennt weder eine Navigation noch eine statische Route; eine Aufnahme mit Seitenaufrufen füllt diesen Nenner.",
};

const CLASS_SOURCE = {
  asset: DOM_SOURCE,
  "dom-node": DOM_SOURCE,
  request: CAPTURE_SOURCE,
  route: ROUTE_SOURCE,
};

/** Denominators per class, sorted, with the probe that enumerated them. */
export function webDenominators(analysis) {
  return Object.keys(ENUMERATORS)
    .sort(compareStrings)
    .map((cls) => {
      const items = enumerate(analysis, cls).length;
      return {
        class: cls,
        probe: `web.${cls}-scan`,
        items: items === 0 ? 1 : items,
        blind_spots:
          items === 0
            ? [...BLIND_SPOTS[cls], EMPTY_REASON[cls]]
            : [...BLIND_SPOTS[cls]],
      };
    });
}

function coveredBy(item, claims) {
  return claims.filter((claim) =>
    asArray(claim.evidence).some(
      (ref) =>
        ref.path === item.source.path &&
        JSON.stringify(ref.selector ?? {}) ===
          JSON.stringify(item.source.selector),
    ),
  );
}

/**
 * One ledger entry per enumerated item.
 *
 * An item stays a gap unless a claim names it by evidence selector, so the
 * coverage number cannot rise because of unrelated observations.
 */
export function webEntries(analysis, claims = []) {
  const entries = [];
  for (const cls of Object.keys(ENUMERATORS).sort(compareStrings)) {
    const items = enumerate(analysis, cls);
    if (items.length === 0) {
      // A class the capture cannot enumerate is recorded as a typed gap with its
      // reason, so the denominator stays measurable instead of being zero and
      // the package says why nothing could be counted.
      const id = `${cls}:keine Beobachtung`;
      entries.push({
        id,
        class: cls,
        subject: "keine Beobachtung",
        source: { path: CLASS_SOURCE[cls], selector: { type: "whole" } },
        status: "gap",
        claims: [],
        gap: {
          id,
          why: EMPTY_REASON[cls],
          action:
            "Eine Aufnahme mit diesem Knotentyp erheben und den Nenner daraus füllen.",
          blocking: false,
        },
      });
      continue;
    }
    for (const item of items) {
      const matches = coveredBy(item, claims);
      const id = `${cls}:${item.subject}`;
      if (matches.length > 0) {
        entries.push({
          id,
          class: cls,
          subject: item.subject,
          source: item.source,
          status: "covered",
          claims: matches.map((claim) => claim.id).sort(compareStrings),
        });
        continue;
      }
      entries.push({
        id,
        class: cls,
        subject: item.subject,
        source: item.source,
        status: "gap",
        claims: [],
        gap: {
          id,
          why: `Für ${cls} "${item.subject}" gibt es keine Behauptung mit Beleg an genau dieser Stelle.`,
          action: `Behauptung für ${cls} "${item.subject}" aus dem Beleg ableiten und mit Selektor belegen.`,
          blocking: false,
        },
      });
    }
  }
  return entries.sort((left, right) => compareStrings(left.id, right.id));
}

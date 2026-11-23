import assert from "node:assert/strict";
import { test } from "vitest";
import { analysisDigest, toAnalysis } from "./analysis.mjs";
import { compile } from "./compile.mjs";
import { sortClaims } from "./claims.mjs";
import { ledgerFromAnalysis } from "./ledger.mjs";

const builtFixture = () => ({
  target: {
    kind: "web",
    input: "https://shop.test",
    name: "Shop",
    url: "https://shop.test",
    final_url: "https://shop.test/",
    size_bytes: null,
    sha256: null,
    platform: "web",
  },
  coverage: ["DOM und sichtbare Oberfläche"],
  capture: {
    completeness: { status: "incomplete", missing_sections: ["events"] },
    completeness_pointer: "/completeness",
    limitations: [],
  },
  surface: {
    title: "Shop",
    url: "https://shop.test",
    lang: "de",
    headings: [{ level: 1, text: "Shop" }],
    buttons: [],
    links: [],
    inputs: [],
    forms: [],
    images: [],
    scripts: [],
    stylesheets: [],
    landmarks: { main: 1 },
    dom_bytes: 10,
    screenshot: { included: false },
    accessibility_excerpt: null,
    description: null,
  },
  behavior: {
    network: {
      requests: [{ method: "POST", path: "/api/orders", status: 201 }],
    },
    events: {
      retained: 56,
      dropped: 0,
      by_kind: [{ name: "request", count: 11 }],
    },
  },
  internals: {},
  data: {},
  dependencies: ["fetch"],
  reconstruction: [
    {
      step: 1,
      title: "Gerüst",
      goal: "Eine leere Seite rendert.",
      inputs: ["DOM"],
      outputs: ["Seite"],
      checks: ["Startseite rendert"],
    },
  ],
  acceptance: ["Startseite rendert"],
});

const ctxFixture = () => ({
  kind: "web",
  target: "https://shop.test",
  includeSources: true,
  evidence: [
    {
      role: "network",
      path: "evidence/network.json",
      bytes: 12,
      sha256: "a".repeat(64),
    },
    {
      role: "capture",
      path: "evidence/web-capture.json",
      bytes: 100,
      sha256: "b".repeat(64),
    },
  ],
  warnings: ["Aufnahme ohne Screenshot"],
  limits: ["nur mit authentifizierter Sitzung beobachtet"],
  openQuestions: [
    {
      id: "O1",
      question: "Wie sieht die Seite aus?",
      why: "Es liegt kein Screenshot im Paket.",
      how: "Aufnahme mit Screenshot wiederholen.",
      evidence: [],
    },
  ],
  probes: [{ id: "web.journey", tags: ["journey-executed"] }],
  producedAt: "2026-11-20T12:00:00.000Z",
  requestedCeiling: "executed",
});

/** Reverses the key order of every object, recursively. */
function reverseKeys(value) {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, item]) => [key, reverseKeys(item)]),
  );
}

test("toAnalysis keeps every fact reachable at its original path", () => {
  const analysis = toAnalysis(builtFixture(), ctxFixture());
  assert.deepEqual(analysis.facts.surface, builtFixture().surface);
  assert.equal(analysis.facts.behavior.network.requests[0].path, "/api/orders");
  assert.equal(analysis.facts.reconstruction[0].title, "Gerüst");
  assert.equal(analysis.facts.acceptance[0], "Startseite rendert");
  assert.deepEqual(analysis.facts.coverage, ["DOM und sichtbare Oberfläche"]);
  assert.equal(analysis.target.name, "Shop");
  assert.deepEqual(analysis.evidence, ctxFixture().evidence);
  assert.deepEqual(analysis.limits, ctxFixture().limits);
  assert.deepEqual(analysis.warnings, ctxFixture().warnings);
  assert.deepEqual(analysis.sources, []);
  assert.equal(analysis.produced_at, ctxFixture().producedAt);
});

test("repeated captured requests produce distinct observed claims", () => {
  const built = builtFixture();
  built.behavior.network.requests.push({
    method: "POST",
    path: "/api/orders",
    status: 201,
  });
  const analysis = toAnalysis(built, ctxFixture());
  const ids = analysis.claims.map((claim) => claim.id);
  assert.equal(new Set(ids).size, ids.length);
  const requests = analysis.claims.filter((claim) =>
    claim.id.startsWith("web.request."),
  );
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0].id, requests[1].id);
});

test("toAnalysis records the run ceiling and the probe that supported it", () => {
  const supported = toAnalysis(builtFixture(), ctxFixture());
  assert.deepEqual(supported.ceiling, {
    requested: "executed",
    ceiling: "executed",
    downgraded_by: [],
  });
  const downgraded = toAnalysis(builtFixture(), {
    ...ctxFixture(),
    probes: [],
  });
  assert.equal(downgraded.ceiling.ceiling, "statically-evidenced");
  assert.deepEqual(downgraded.ceiling.downgraded_by, [
    "web:no-journey-executed",
  ]);
});

test("the analysis digest ignores key order and produced_at", () => {
  const first = toAnalysis(builtFixture(), ctxFixture());
  const reordered = toAnalysis(reverseKeys(builtFixture()), {
    ...ctxFixture(),
    producedAt: "2027-01-01T00:00:00.000Z",
  });
  assert.equal(analysisDigest(first), analysisDigest(reordered));
  assert.match(analysisDigest(first), /^[0-9a-f]{64}$/);
  assert.equal(first.id, `an-${analysisDigest(first).slice(0, 16)}`);
});

test("a changed fact changes the digest", () => {
  const first = toAnalysis(builtFixture(), ctxFixture());
  const changed = builtFixture();
  changed.surface.headings[0].text = "Anderer Titel";
  const second = toAnalysis(changed, ctxFixture());
  assert.notEqual(analysisDigest(second), analysisDigest(first));

  const otherEvidence = toAnalysis(builtFixture(), {
    ...ctxFixture(),
    evidence: [{ ...ctxFixture().evidence[0], sha256: "b".repeat(64) }],
  });
  assert.notEqual(analysisDigest(otherEvidence), analysisDigest(first));
});

test("claims separate what was observed, derived and assumed", () => {
  const analysis = toAnalysis(builtFixture(), ctxFixture());
  const observed = analysis.claims.find((claim) => claim.kind === "observed");
  const derived = analysis.claims.find(
    (claim) =>
      claim.kind === "derived" &&
      claim.derivation.rule === "reconstruction.step",
  );
  const assumed = analysis.claims.find((claim) => claim.kind === "assumed");

  assert.equal(observed.evidence[0].path, "evidence/network.json");
  assert.equal(observed.ceiling, "statically-evidenced");
  assert.equal(observed.falsifier, "gap:evidence:evidence/network.json");

  assert.equal(derived.derivation.rule, "reconstruction.step");
  assert.equal(derived.ceiling, "executed");

  assert.equal(assumed.ceiling, "inferred-only");
  assert.equal(
    assumed.assumption.resolution,
    "Aufnahme mit Screenshot wiederholen.",
  );
  assert.equal(assumed.evidence.length, 0);

  assert.deepEqual(
    analysis.claims.map((claim) => claim.id),
    sortClaims(analysis.claims).map((claim) => claim.id),
  );
});

test("every claim stays within the run ceiling and the ledger accounts for it", () => {
  const analysis = toAnalysis(builtFixture(), { ...ctxFixture(), probes: [] });
  assert.equal(analysis.ceiling.ceiling, "statically-evidenced");
  for (const claim of analysis.claims) {
    assert.notEqual(claim.ceiling, "executed", claim.id);
  }
  const accounted = new Set(
    analysis.ledger.flatMap((entry) => entry.claims || []),
  );
  for (const claim of analysis.claims) {
    assert.equal(accounted.has(claim.id), true, claim.id);
  }
});

const interactionFixture = () => {
  const built = builtFixture();
  built.surface.buttons = [{ id: "buy", label: "Kaufen" }];
  built.surface.links = [{ href: "/orders" }];
  built.behavior = {
    ...built.behavior,
    steps: [],
    navigation: [],
    events: { retained: 2, dropped: 0, bindings: [], by_kind: [] },
    console: [],
    page_errors: [],
    network: {
      transactions: 1,
      failed: 0,
      by_origin: [],
      by_resource_type: [],
      endpoints: [{ name: "POST https://shop.test/api/orders", count: 1 }],
      contracts: [],
      requests: built.behavior.network.requests,
    },
  };
  built.internals = {
    statistics: null,
    semantic_graph: {
      nodes: 0,
      relations: 0,
      by_kind: [],
      functions: [],
      call_sites: [],
      modules: [],
      requests: [],
      relations_by_kind: [],
    },
    application_graph: { nodes: 0, edges: 0, by_kind: [], modules: [] },
    routes: [],
  };
  return built;
};

const interactionCtx = () => ({
  ...ctxFixture(),
  evidence: [
    ...ctxFixture().evidence,
    {
      role: "surface",
      path: "surface/dom.html",
      bytes: 20,
      sha256: "b".repeat(64),
    },
  ],
});

test("toAnalysis observes each captured request and interactive DOM node", () => {
  const analysis = toAnalysis(interactionFixture(), interactionCtx());
  const request = analysis.claims.find(
    (claim) => claim.subject === "/behavior/network/requests/0",
  );
  assert.equal(request.kind, "observed");
  assert.deepEqual(request.evidence, [
    {
      path: "evidence/web-capture.json",
      selector: { type: "request", index: 0 },
    },
  ]);
  const button = analysis.claims.find(
    (claim) => claim.subject === "/surface/buttons/0",
  );
  assert.deepEqual(button.evidence, [
    { path: "surface/dom.html", selector: { type: "dom", path: "#buy" } },
  ]);
  const link = analysis.claims.find(
    (claim) => claim.subject === "/surface/links/0",
  );
  assert.deepEqual(link.evidence[0].selector, {
    type: "dom",
    path: 'a[href="/orders"]',
  });
});

test("the compiled package emits http and dom checks from those observations", () => {
  const analysis = toAnalysis(interactionFixture(), interactionCtx());
  const compiled = compile(analysis);
  const kinds = [
    ...new Set(compiled.acceptance.checks.map((c) => c.kind)),
  ].sort();
  assert.deepEqual(kinds, ["dom", "http", "structure"]);
  assert.deepEqual(
    compiled.acceptance.checks
      .filter((check) => check.kind === "http")
      .map((check) => check.request.selector.index),
    [0],
  );
});

test("labels that normalise to the same slug keep distinct claims", () => {
  const built = interactionFixture();
  built.surface.buttons = [
    { label: "200 + 10%" },
    { label: "200 × 10%" },
    { label: "%" },
  ];
  const analysis = toAnalysis(built, interactionCtx());
  const buttons = analysis.claims.filter((claim) =>
    claim.id.startsWith("web.dom-node.button"),
  );
  assert.equal(buttons.length, 3);
  const ids = buttons.map((claim) => claim.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("an evidence-file claim never claims more than a static ceiling", () => {
  const analysis = toAnalysis(builtFixture(), ctxFixture());
  assert.equal(analysis.ceiling.ceiling, "executed");
  const file = analysis.claims.find(
    (claim) => claim.subject === "/evidence/evidence/network.json",
  );
  assert.equal(file.ceiling, "statically-evidenced");
  const request = analysis.claims.find(
    (claim) => claim.subject === "/behavior/network/requests/0",
  );
  assert.equal(request.ceiling, "executed");
});

test("capture completeness explains retained events instead of hiding them", () => {
  const analysis = toAnalysis(builtFixture(), ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.capture-completeness."),
  );
  assert.ok(claim, "capture completeness claim is missing");
  assert.equal(claim.kind, "derived");
  assert.equal(claim.derivation.rule, "capture.completeness");
  assert.match(claim.statement, /events/);
  assert.match(claim.statement, /56 Event/);
  const entry = analysis.ledger.find(
    (item) => item.class === "capture-completeness",
  );
  assert.equal(entry.status, "covered");
  assert.equal(entry.gap, undefined);
});

test("service calls become observed claims with their own denominator", () => {
  const built = builtFixture();
  built.internals.services = {
    calls: [
      {
        kind: "network",
        host: "api.openai.com",
        provider: "openai",
        provider_name: "OpenAI",
        ai: true,
        assumed: false,
        models: ["gpt-4o"],
        method: "POST",
        url: "https://api.openai.com/v1/chat/completions",
        pointer: "/calls/0",
      },
    ],
    absence: { confirmed: false, ai_calls: 1, why: "Ein KI-Aufruf." },
  };
  const analysis = toAnalysis(built, ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.service-call."),
  );
  assert.equal(claim.kind, "observed");
  assert.equal(claim.evidence[0].path, "evidence/service-inventory.json");
  assert.deepEqual(claim.evidence[0].selector, {
    type: "pointer",
    pointer: "/calls/0",
  });
  assert.match(claim.statement, /OpenAI/);
  assert.match(claim.statement, /gpt-4o/);
  const entry = analysis.ledger.find((item) => item.class === "service-call");
  assert.equal(entry.status, "covered");
  const denominator = ledgerFromAnalysis(analysis).denominators.find(
    (item) => item.class === "service-call",
  );
  assert.equal(denominator.items, 1);
});

test("a live Worker negotiation check becomes a recorded observation", () => {
  const built = builtFixture();
  built.internals.worker_negotiation = {
    complete: true,
    missing: [],
    checks: [
      {
        id: "markdown-get",
        method: "GET",
        path: "/",
        accept: "text/markdown",
        status: 200,
        contentType: "text/markdown; charset=utf-8",
        vary: "Accept",
        link: '</index.md>; rel="alternate"; type="text/markdown"',
        ok: true,
      },
    ],
  };
  const analysis = toAnalysis(built, ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.worker-negotiation."),
  );
  assert.equal(claim.kind, "observed");
  assert.equal(claim.ceiling, "statically-evidenced");
  assert.match(claim.statement, /text\/markdown/);
  const entry = analysis.ledger.find(
    (item) => item.class === "worker-negotiation",
  );
  assert.equal(entry.status, "covered");
  const denominator = ledgerFromAnalysis(analysis).denominators.find(
    (item) => item.class === "worker-negotiation",
  );
  assert.equal(denominator.items, 1);
});

test("a complete route sweep becomes a recorded claim for every route", () => {
  const built = builtFixture();
  built.internals = {
    routes: [
      {
        path: "/",
        url: "https://shop.test/",
        kind: "site-page",
        method: "GET",
        source: "surface/site-routes.json",
        pointer: "/routes/0",
        status: 200,
        render_pointer: "/routes/0",
      },
    ],
    route_sweep: {
      base: "http://127.0.0.1:8901",
      summary: { total: 1, ok: 1, failed: 0 },
    },
  };
  const analysis = toAnalysis(built, ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.route-sweep."),
  );
  assert.equal(claim.kind, "observed");
  assert.equal(claim.ceiling, "statically-evidenced");
  assert.match(claim.statement, /1\/1 Routen/);
  const entry = analysis.ledger.find((item) => item.class === "route-sweep");
  assert.equal(entry.status, "covered");
  const route = analysis.claims.find(
    (item) => item.id.startsWith("web.route.") && item.subject === "/routes/0",
  );
  assert.equal(
    route.evidence.some(
      (ref) =>
        ref.path === "evidence/route-sweep.json" &&
        ref.selector.pointer === "/routes/0",
    ),
    true,
  );
});

test("a route sweep with a failed route stays a blocking gap", () => {
  const built = builtFixture();
  built.internals = {
    route_sweep: {
      base: "http://127.0.0.1:8901",
      summary: { total: 2, ok: 1, failed: 1 },
    },
  };
  const analysis = toAnalysis(built, ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.route-sweep."),
  );
  assert.equal(claim.kind, "assumed");
  assert.equal(claim.ceiling, "inferred-only");
  const entry = analysis.ledger.find((item) => item.class === "route-sweep");
  assert.equal(entry.status, "gap");
  assert.equal(entry.gap.blocking, true);
});

test("an exact pixel diff with a measured mask becomes a recorded claim", () => {
  const built = builtFixture();
  built.internals.visual = {
    pixel_diff: {
      reference: { path: "surface/screenshot.png" },
      rebuild: { screenshot: "surface/rebuild-screenshot.png" },
      mask: {
        selector: ".nav-github",
        counter_selector: ".nav-github-count",
        padding: 2,
        rect: { x: 1043.390625, y: 20, width: 106.609375, height: 48 },
      },
      diff: {
        width: 1280,
        height: 900,
        differing: 0,
        ratio: 0,
        considered: 1146864,
        masked: 5136,
        bbox: null,
        exact: true,
      },
      verdict: "exact",
    },
  };
  const analysis = toAnalysis(built, ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.visual-pixels."),
  );
  assert.equal(claim.kind, "observed");
  assert.equal(claim.ceiling, "statically-evidenced");
  assert.equal(claim.evidence[0].path, "evidence/pixel-diff.json");
  assert.deepEqual(claim.evidence[0].selector, {
    type: "pointer",
    pointer: "/diff",
  });
  assert.match(claim.statement, /0 abweichende Pixel/);
  const entry = analysis.ledger.find((item) => item.class === "visual-pixels");
  assert.equal(entry.status, "covered");
  const denominator = ledgerFromAnalysis(analysis).denominators.find(
    (item) => item.class === "visual-pixels",
  );
  assert.equal(denominator.items, 1);
});

test("a pixel diff without a measured mask stays a blocking gap", () => {
  const built = builtFixture();
  built.internals.visual = {
    pixel_diff: {
      reference: { path: "surface/screenshot.png" },
      rebuild: { screenshot: "surface/rebuild-screenshot.png" },
      mask: { selector: ".nav-github", rect: null },
      diff: {
        width: 1280,
        height: 900,
        differing: 120,
        bbox: { x: 1044, y: 376, width: 8, height: 15 },
        exact: false,
      },
      verdict: "different",
    },
  };
  const analysis = toAnalysis(built, ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.visual-pixels."),
  );
  assert.equal(claim.kind, "assumed");
  assert.equal(claim.ceiling, "inferred-only");
  const entry = analysis.ledger.find((item) => item.class === "visual-pixels");
  assert.equal(entry.status, "gap");
  assert.equal(entry.gap.blocking, true);
});

test("a failed Worker negotiation check stays a blocking gap", () => {
  const built = builtFixture();
  built.internals.worker_negotiation = {
    complete: false,
    missing: ["markdown-get"],
    checks: [
      {
        id: "markdown-get",
        method: "GET",
        path: "/",
        accept: "text/markdown",
        status: 500,
        contentType: "text/html",
        ok: false,
      },
    ],
  };
  const analysis = toAnalysis(built, ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.worker-negotiation."),
  );
  assert.equal(claim.kind, "assumed");
  assert.equal(claim.ceiling, "inferred-only");
  const entry = analysis.ledger.find(
    (item) => item.class === "worker-negotiation",
  );
  assert.equal(entry.status, "gap");
  assert.equal(entry.gap.blocking, true);
});

test("unproven AI absence is a blocking gap, not a covered claim", () => {
  const built = builtFixture();
  built.internals.services = {
    calls: [],
    absence: {
      status: "unknown",
      confirmed: false,
      ai_calls: 0,
      why: "Die Aufnahme meldet incomplete.",
    },
  };
  const analysis = toAnalysis(built, ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.service-absence."),
  );
  assert.equal(claim.kind, "assumed");
  assert.equal(claim.ceiling, "inferred-only");
  assert.match(claim.statement, /unknown/);
  const entry = analysis.ledger.find(
    (item) => item.class === "service-absence",
  );
  assert.equal(entry.status, "gap");
  assert.equal(entry.gap.blocking, true);
});

test("proven AI absence derives from the completeness claim", () => {
  const built = builtFixture();
  built.capture.completeness = { status: "complete", missing_sections: [] };
  built.internals.services = {
    calls: [],
    absence: {
      status: "observed-absent",
      confirmed: true,
      ai_calls: 0,
      why: "Vollständige Aufnahme und ein gescanntes Skript ohne KI-Aufruf.",
    },
  };
  const analysis = toAnalysis(built, ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.service-absence."),
  );
  assert.equal(claim.kind, "derived");
  assert.match(claim.statement, /observed-absent/);
  assert.match(
    claim.statement,
    /Begrenzte Negativaussage der Homepage-Aufnahme/,
  );
  assert.match(claim.statement, /kein vollständiger KI-Nachweis/);
  assert.ok(
    claim.limits.some(
      (limit) =>
        /Andere Seiten/.test(limit) &&
        /kein vollständiger KI-Nachweis/.test(limit),
    ),
  );
  assert.equal(claim.derivation.rule, "services.absence");
  assert.ok(
    claim.derivation.inputs.some((id) =>
      id.startsWith("web.capture-completeness."),
    ),
  );
  const entry = analysis.ledger.find(
    (item) => item.class === "service-absence",
  );
  assert.equal(entry.status, "covered");
  const denominator = ledgerFromAnalysis(analysis).denominators.find(
    (item) => item.class === "service-absence",
  );
  assert.match(
    denominator.blind_spots.join(" "),
    /begrenzte Negativaussage der Homepage-Aufnahme; kein vollständiger KI-Nachweis/,
  );
});

test("an unknown absence status stays a blocking gap even if a caller sets confirmed", () => {
  const built = builtFixture();
  built.capture.completeness = { status: "complete", missing_sections: [] };
  built.internals.services = {
    calls: [],
    absence: {
      status: "unknown",
      confirmed: true,
      ai_calls: 0,
      gaps: ["routes: 481/482"],
      why: "Die Routenabdeckung ist unvollständig.",
    },
  };
  const analysis = toAnalysis(built, ctxFixture());
  const claim = analysis.claims.find((entry) =>
    entry.id.startsWith("web.service-absence."),
  );
  assert.match(claim.statement, /unknown/);
  const entry = analysis.ledger.find(
    (item) => item.class === "service-absence",
  );
  assert.equal(entry.status, "gap");
  assert.equal(entry.gap.blocking, true);
});

test("capture completeness is a blocking gap for a missing non-event section", () => {
  const built = builtFixture();
  built.capture.completeness = {
    status: "incomplete",
    missing_sections: ["screenshot"],
  };
  const analysis = toAnalysis(built, ctxFixture());
  const entry = analysis.ledger.find(
    (item) => item.class === "capture-completeness",
  );
  assert.equal(entry.status, "gap");
  assert.match(entry.gap.why, /screenshot/);
  assert.equal(entry.gap.blocking, true);
});

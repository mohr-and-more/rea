# Blueprint Capture Contract

**Status:** binding; implementation conformance pending
**Owner:** blueprint capture and compilation (`ui/blueprint.mjs`,
`ui/blueprint/`)
**Applies to:** every `web` blueprint that is presented as complete
**Related:**
[browser scenario contract](../../../guides/web/browser-scenario-contract.md),
[claim compiler](../claim-compiler/spec.md),
[claim-compiler ADR](../../../adr/blueprint/claim-compiler-and-proof-ceilings.md),
[reconstruction readiness](../../../development/reconstruction-readiness.md)

> This document is normative. A package that does not satisfy every applicable
> MUST is not blueprint-complete, regardless of what a producer reports. Where
> the current implementation differs, the difference is a blocking gap recorded
> in §14, not an exception. This document changes no scanner, capture, gate or
> generator code.

## 1. Purpose

The blueprint is the single source of truth from which an external coding agent
must rebuild the observed web application without asking the original author a
question. That is only possible when the package says, with evidence, which
pages and API routes exist, which actions produced which state, which network
and streaming traffic occurred, which sources implement the behaviour, which
server paths own the requests, and which third-party or AI services were used.

This contract fixes those evidence domains and the exact conditions under which
the pipeline may report `complete` and under which the negative claim
`web.service-absence.ai` may be `observed-absent`. The corresponding ledger
entry is `service-absence:ai`. The contract does not add a new capture
mechanism; it fixes the meaning of the records that the implementation already
produces.

## 2. Normative Terms

- **MUST**, **MUST NOT** and **SHOULD** have their usual RFC 2119 meaning.
- **Universe**: the finite, explicitly enumerated set of items belonging to one
  evidence domain. An empty universe is valid only with a proof of
  non-applicability; it is never inferred from missing data.
- **Accounted**: an item is observed, derived from observations, or recorded as
  `unknown` with a reason and a resolution. An item in none of those states is
  a **silent omission** and MUST fail the gate.
- **Observation**: a value produced by the capture provider or a named static
  probe, with a package-relative pointer and, unless it is a derived file, a
  SHA-256 over the retained bytes.
- **Unknown**: the evidence needed to decide the item is absent, unreadable,
  truncated, unmatched or outside the observed scope. Unknown is a result, not
  a blank. It MUST name the missing evidence and the action that would close it.
- **Not applicable**: the domain provably cannot exist for this target, such as
  a server-route inventory for a publish tree containing only static files and
  no server deployment artifact. The proof MUST be recorded; a missing
  inventory is not a proof of non-applicability.
- **Capture-complete**: the producer-local verdict for one browser scenario. It
  means every requested section was captured without loss. It does not mean
  that the route, source, server or service universes are closed.
- **Blueprint-complete**: the package-wide verdict. Every domain in this
  contract is complete, every item is accounted for, every claim has resolving
  evidence, the ledger closes at ratio 1, and the gate has no blocking gap.
- **Complete** in this document means blueprint-complete unless written as
  `capture.completeness.status = complete` or `capture-complete`.

The status `complete_within_window` from passive CDP observation is not a
synonym for either capture-complete or blueprint-complete. It describes a
bounded passive observation and MUST NOT be mapped onto this contract.

## 3. Evidence Envelope and Identifiers

The package MUST ship these records at these package-relative paths:

| Record                 | Path                              | Purpose                                                    |
| ---------------------- | --------------------------------- | ---------------------------------------------------------- |
| Browser capture        | `evidence/web-capture.json`       | Scenario, steps, actions and the event journal             |
| Published route list   | `surface/site-routes.json`        | Document routes in the publish tree and their render proof |
| Live route sweep       | `evidence/route-sweep.json`       | One browser render observation per document route          |
| Static source analysis | `evidence/source-analysis.json`   | Routes, functions, calls, outbound calls and error paths   |
| Service inventory      | `evidence/service-inventory.json` | Observed and static AI/third-party communication           |
| Closure ledger         | `ledger.json`                     | Denominators, entries and closure                          |
| Source tree            | `source/`                         | Authored source, published assets and captured scripts     |
| Surface artifacts      | `surface/`                        | DOM, accessibility, screenshot, storage and history        |

The capture MAY be wrapped in an Evidence envelope. Readers MUST normalise the
record through `normalized_result` (or `records[0].normalized_result`) and MUST
preserve the JSON pointer prefix in every claim. A claim pointing at the
unwrapped shape while the packaged file is wrapped is unresolved.

Every record MUST carry its schema name and schema version where the producer
defines one. Unknown schema versions MUST be refused, not guessed. Every
evidence reference MUST use a package-relative path, a JSON pointer or a typed
selector that resolves inside the packaged file, and the SHA-256 of the bytes
the claim was derived from. A digest over a different representation is a hash
mismatch, not a warning.

An `evidence_id` identifies one immutable evidence set. Re-running a capture
against different inputs MUST produce a different evidence identity; rerunning
the same inputs MUST be reproducible. Host paths MUST NOT appear in the
package, including in `root`, `file`, `directory` or source-location fields.

### 3.1 Capture record

The normalised capture has these top-level keys and semantics:

| Field          | Required content                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `scenario`     | `start_origin`, `action_count`, `secret_references`, `network_content`, `limits`, `event_families` |
| `steps`        | One initial step plus one step per declared action                                                 |
| `events`       | `retained`, `dropped`, `items`, `omissions`                                                        |
| `completeness` | `status`, `equality_eligible`, `missing_sections`, `truncated_sections`                            |
| `limitations`  | Producer limits that narrow what the capture proves                                                |
| `browser`      | Provider identity and ownership/cleanup state                                                      |
| `duration_ms`  | Non-negative capture duration                                                                      |

Each `steps[]` entry uses `step_index`, `step_id`, `action`, `status`, `error`,
`elapsed_ms`, `before_url`, `after_url`, `event_sequence_start`,
`event_sequence_end`, `artifacts` and `completeness`. The action vocabulary is
`goto`, `click`, `fill`, `press`, `select_option`, `check`, `uncheck`,
`wait_for`, `request` and `wait_for_timeout`; the implicit initial step uses
`goto_start`. Step statuses are `completed`, `failed` and `cancelled`.

The `capture` input object selects `after_each_step`, `at_end`, `events`,
`network` and `limits`; the normalised record exposes the resolved event
families, network selection and limits under `scenario`. A contract reference to
`capture.limits` therefore means the request field, while the packaged value is
`scenario.limits`.

### 3.2 Ledger and gate identifiers

The following identifiers are real and MUST be used as written:

| Identifier                                  | Meaning                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| `ledger.json#/denominators`                 | Array of `{ class, probe, items, blind_spots }`                         |
| `ledger.json#/entries`                      | Array of `{ id, class, subject, source, status, claims, gap? }`         |
| `ledger.json#/closure`                      | `{ covered, gap, out_of_scope, ratio }`                                 |
| `blueprint.json#/claims`                    | Claim array                                                             |
| `blueprint.json#/gate`                      | `{ ok, status, coverage, violations }`                                  |
| `blueprint.json#/closure`                   | The same closure projection as `ledger.json#/closure`                   |
| `service-absence:ai`                        | Ledger entry id for the AI-absence subject                              |
| `web.service-absence.ai`                    | Claim id for a web target; generally `<targetClass>.service-absence.ai` |
| `capture-completeness:capture completeness` | Ledger entry id for the capture-completeness subject                    |
| `web.capture-completeness.<status>`         | Claim id for the capture-completeness subject                           |
| `service-call:<kind>:<host-or-file>:...`    | Ledger entry id for an inventoried service call                         |
| `route-sweep:all routes`                    | Ledger entry id for the aggregate route-sweep claim                     |

`blueprint.json#/gate.violations` is a count in the packaged blueprint. The
in-memory `gate()` result has a `violations` array; both describe the same
violations. `blueprint.json#/gate.coverage` is the gate's ledger ratio, while
`blueprint.json#/closure.ratio` is the closure projection. A checker MUST
compare the projected ratio, not a copied status string.

The implementation builds the absence entry as `service-absence:${subject}`;
for `subject = ai` the packaged identifier is exactly `service-absence:ai`.
The claim id is built by `claimId(<targetClass>.service-absence, subject)`, so
`web.service-absence.ai` is the web instance of `<targetClass>.service-absence.ai`.
The same generated-id rule applies to `web.capture-completeness.<status>` and
to the dynamic `service-call:` and `route-sweep:` entry names.

## 4. Required Capture Profile

A blueprint capture MUST be produced with this profile. It is input evidence,
not an optional quality setting.

1. `scenario.event_families` MUST contain all eight families: `console`,
   `page-errors`, `network`, `websockets`, `frames`, `workers`, `popups` and
   `downloads`.
2. `scenario.network_content` MUST set `request_body`, `response_body` and
   `header_values` to `true`.
3. Every step MUST request `dom`, `accessibility`, `url`, `history` and
   `storage`. The final step MUST additionally request `screenshot`.
   Intermediate screenshots are optional; when requested, their state is
   subject to the same completeness rule.
4. Every requested artifact MUST be `captured`, except `screenshot` on steps
   where it was not requested, which MUST be `not_requested`. A requested
   artifact in `missing` or `truncated` state blocks capture-completeness.
5. The input `capture.limits`, recorded as `scenario.limits`, MUST be high
   enough that no selected event, network transaction, header or body is
   dropped. Budget exhaustion is recorded as `truncated` or in
   `events.omissions`; it can never be complete.
6. Every declared secret MUST be referenced through `scenario.secret_references`
   and redacted at capture time. Redaction is not an omission: the record must
   state that the value was redacted, and the retained representation must be
   hashed.
7. The capture MUST contain at least one completed document navigation and one
   observed request/response transaction. A scenario producing no network
   observation cannot establish a complete web capture.

`capture.completeness.status = complete` is valid only when every requested
section of every step is `captured`, `missing_sections` and
`truncated_sections` are empty, and `equality_eligible` is `true`. A
`not_requested` section counts as complete for the producer's local verdict but
does not satisfy this contract unless Section 4 requires it.

The capture MUST state its own limits. It MUST NOT claim that background work,
future navigation, unobserved server work or an unbounded stream has finished.

## 5. Routes

### 5.1 Route sources

The route universe MUST be the finite union of:

- `surface/site-routes.json#/routes`: every page document in the published
  tree. A page is an `.html` file. An `index.html` maps to its directory path,
  with the root and trailing slash normalised to `/`; any other HTML file maps
  to its publish path, or to the route declared by the deployment manifest when
  the server rewrites it. Non-page assets are sources, not document routes.
- `evidence/source-analysis.json#/routes`: every server or API route found by
  static analysis, with `method`, `path`, `kind`, `file`, `line`, `handler` and
  `signature`.
- `evidence/web-analysis.json#/route_inventory/routes` where that separate
  static route inventory is supplied. Its entries are identified by the route
  claim's `path`, `url`, `kind`, `source` and `pointer`.
- `steps[].before_url`, `steps[].after_url`, `surface.url` and
  `surface.final_url`: every document navigation target named by the capture.

The route denominator's subject is `${method} ${url}`; the route class probe is
`web.route-scan` in `ledger.json#/denominators`. The identity is the method plus
the normalised URL path; a query string does not create a second route identity,
but its parameter names belong to the request contract. Two observations of the
same identity are two observations, not two routes.

A dynamic route pattern (for example `/users/:id`) MUST enumerate every concrete
value observed in the capture and every value derivable from the published
tree. An unresolved placeholder is an `unknown`; it blocks route completeness.

### 5.2 Route records

`surface/site-routes.json#/routes[]` MUST contain:

| Field                    | Requirement                                            |
| ------------------------ | ------------------------------------------------------ |
| `path`                   | Normalised route path starting with `/`                |
| `url`                    | Absolute URL on the capture origin                     |
| `file`                   | Package-relative publish file                          |
| `bytes`, `sha256`        | Size and digest of the published HTML                  |
| `status`, `content_type` | Live fetch result, or `null` when it was not fetched   |
| `rendered`               | Render observation or `null` with a reason             |
| `rendered.status`        | HTTP status of the rendered document                   |
| `rendered.dom_sha256`    | SHA-256 of the rendered DOM, 64 hex                    |
| `rendered.attempts`      | Attempt count when `rendered.mode` is `browser-render` |
| `rendered.error`         | Null on success; a named error on failure              |

The inventory MUST retain `counts.routes`, `counts.rendered_routes`,
`counts.html`, `counts.locales` and `locale_pages`, and the `route_sweep`
summary. Counts MUST be derived from the arrays, not supplied independently.

`evidence/route-sweep.json` MUST retain every route, including failed routes,
with `path`, `url`, `status`, `title`, `h1`, `dom_sha256`, `error` and
`attempts`. The sweep MUST NOT skip a route. A failed first attempt MAY be
retried once; the final result is the retained observation. The sweep MUST use
the same origin as the capture, and each `url` MUST rebase the inventory path on
that origin. `summary` has `total`, `ok` and `failed`.

### 5.3 Server and API mapping

`evidence/source-analysis.json#/routes[]` MUST record `method`, `path`, `kind`,
`file`, `line`, `handler` and `signature` where the analyser can prove them.
`kind` is one of the analysed route forms, including `next-app-route`,
`next-pages-api`, `express-route`, `node-route`, `regex-route` and
`prefix-route`. A missing handler or location is an `unknown` and a blocking
gap. A `regex-route` additionally carries `regex`.

`behavior.server` in `blueprint.json` MUST, when a server exists, contain
`root`, `coverage`, `routes`, `outbound`, `functions`, `calls`, `errors`,
`observed` and `unmatched`. `behavior.server.coverage` contains
`files_scanned`, `bytes_scanned`, `files_skipped`, `truncated`, `observed` and
`matched`. `behavior.server.unmatched` is an array of `"METHOD path"` strings
for unmatched observed API requests; there is no `coverage.unmatched` field.

Every observed same-origin API request MUST map to exactly one source route or
be explicitly classified as an external service call. A request in
`behavior.server.unmatched` is a blocking gap. A route that exists in source but
was never observed is still a route; it must be invoked or declared static-only
with evidence.

When the target has no server routes, non-applicability MUST be proved by all
of: a publish tree containing no server bundle or function artifact, a
deployment configuration with no server functions, and no observed same-origin
API request. A browser-only observation is not proof that no backend exists; it
only proves that the backend was not observed.

### 5.4 Route condition

The route condition is satisfied only when all of the following hold:

1. The route universe is finite and fully enumerated, with no unresolved
   dynamic placeholder.
2. Every document route has `rendered.status = 200`, a non-empty
   `rendered.dom_sha256` and no render error.
3. `evidence/route-sweep.json#/summary.total` equals the number of document
   routes, `summary.ok` equals `summary.total`, and `summary.failed` is zero.
4. Every observed same-origin API request maps to an API route and every API
   route is observed or proven static-only.
5. If the server domain is not applicable, the proof in Section 5.3 is present.

The denominator comparison is set equality, not `observed >= expected`. A
surplus observation never compensates for a missing route. The services-level
field `internals.services.coverage.denominators.routes.complete` is only the
published-site route check; it is not by itself the contract's route condition.

## 6. Actions

The action universe MUST contain every declared scenario action plus the
implicit `goto_start` step. For every action and the start step, the capture
MUST record:

| Field                                        | Requirement                                      |
| -------------------------------------------- | ------------------------------------------------ |
| `step_id`, `step_index`                      | Unique, stable, zero-based and contiguous        |
| `action`                                     | The declared action, or `goto_start` for index 0 |
| `status`                                     | `completed` for every step                       |
| `error`                                      | `null` when completed                            |
| `before_url`, `after_url`                    | Sanitised URLs before and after the action       |
| `elapsed_ms`                                 | Non-negative duration                            |
| `event_sequence_start`, `event_sequence_end` | The step's journal range                         |
| `artifacts`                                  | The required Section 4 profile                   |
| `completeness`                               | Complete for the requested sections              |

`scenario.action_count` MUST equal the number of declared actions, the number
of non-start steps and `steps.length - 1`. A missing action, a `failed` or
`cancelled` step, a non-unique `step_id`, or a step with a missing required
artifact blocks action-completeness. A failed action MUST NOT be replaced by a
later successful action in the denominator.

A `request` action MUST additionally prove its method, path, request body,
response status and saved values through the captured request/response
transactions. A `wait_for_timeout` action proves only that time elapsed; it
never proves that the application was ready. A blueprint may use a timeout, but
must not infer readiness from it.

The services-level action denominator is
`internals.services.coverage.denominators.actions` with `expected`, `observed`
and `complete`; it compares `scenario.action_count` with the non-start steps and
requires no failed step.

## 7. Network and Streaming Events

### 7.1 Event families and kinds

The event family selection and journal MUST cover all of these kinds:

| Family        | Kinds                                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `console`     | `console`                                                                                            |
| `page-errors` | `page-error`                                                                                         |
| `network`     | `request`, `response`, `request-failed`, `request-finished`, `request-unfinished`, `network-content` |
| `websockets`  | `websocket-opened`, `websocket-closed`, `websocket-frame-sent`, `websocket-frame-received`           |
| `frames`      | `frame-attached`, `frame-detached`, `frame-navigated`                                                |
| `workers`     | `worker-created`, `worker-closed`                                                                    |
| `popups`      | `popup-opened`, `popup-closed`                                                                       |
| `downloads`   | `download-cancelled`                                                                                 |

The `downloads` family records cancellation evidence only. A completed download
MUST be captured as a source or surface artifact, or recorded as a blocking
unknown; it MUST NOT disappear because no completed-download event exists.

### 7.2 Journal invariants

The normalised capture MUST contain `events.retained`, `events.dropped`,
`events.items` and `events.omissions`. The following MUST hold:

1. `retained` equals the length of `items`; both are non-negative integers.
2. `dropped` is zero.
3. `omissions.by_kind`, `omissions.network_transactions` and
   `omissions.network_transaction_range` are empty/null. No `max-events`, body,
   allocation or network-transaction budget reason may appear.
4. Every event has a positive `sequence`; the sequences are exactly
   `1..retained`, each once.
5. Every event's `step_index` is an existing step, and its sequence lies inside
   that step's `event_sequence_start..event_sequence_end` range.
6. The step ranges partition the journal. A range may be empty only when
   `event_sequence_end = event_sequence_start - 1`; empty ranges may share the
   next start. No event may sit outside all ranges.
7. `capture.completeness.status` is `complete`,
   `capture.completeness.missing_sections` does not contain `events`, and
   `capture.completeness.truncated_sections` is empty.

An empty event family means that no such event was observed inside the capture
window. It is not proof that the corresponding code path cannot run.

### 7.3 Network transactions

Every `request` event MUST carry `transaction_id`, `method`, `url`,
`resource_type` and `header_names`. Redirect fields MUST obey the producer's
schema: `redirected_from_transaction_state` is `root` or `unknown` exactly when
the predecessor ID is null, and is absent when a predecessor is linked.

Each transaction MUST have exactly one terminal event: `request-finished`,
`request-failed` or `request-unfinished`. A `response` event may accompany a
finished transaction but is not its terminal state. Every `network-content`
event MUST reference an existing `source_event_sequence`, MUST name the matching
transaction and MUST match its `request` or `response` phase. Orphan content is
a blocking gap.

For every transaction, when network content was selected:

- A request body that can exist MUST be `captured`. `not_exposed` is acceptable
  only for a method and header set that cannot carry a body; for a method that
  can carry one, `not_exposed` is an unknown.
- A completed response MUST have a captured response body. `unavailable`,
  `body-read-failed`, `body-read-timeout`, `body-size-limit`,
  `body-allocation-limit`, `capture-ended` and `response-unfinished` are gaps.
- Headers MUST be captured with names, values (or explicit redaction) and
  producer order. `not_requested` is invalid when header values were selected.
- Captured bodies MUST decode canonically, match `bytes` and `sha256`, and
  retain `media_type` with `media_type_source`. A truncated body is a gap.
- A redirect predecessor that is null and `unknown` MUST be reported as an
  unknown hop, not as proof that the chain started there.

The Playwright response-body provenance limitation MUST remain in
`capture.limitations`. It may narrow what the bytes prove; it does not excuse a
missing body.

### 7.4 Streaming

Streaming traffic is complete only when its framing is complete, not merely
when the connection opened.

- **WebSocket:** every `websocket-opened` MUST have a matching
  `websocket-closed` for the same URL, and every frame MUST lie between them.
  A text frame MUST carry `payload_text`; a frame with `truncated = true` is a
  gap. Binary frames are retained as metadata with `payload_type = binary`; if
  the binary payload is not captured elsewhere, the payload is a declared
  unknown and the blueprint cannot claim byte-level streaming completeness.
- **Server-sent events / event streams:** an SSE response is a `response`
  transaction with `network-content` whose `media_type` is `text/event-stream`
  (or whose captured body carries the `data:` framing). The retained response
  body MUST contain the complete selected stream, with no `not_exposed`,
  truncation or unfinished state. A stream still open when the scenario ends is
  `request-unfinished`; that is an explicit gap, not a complete stream.
- **Frames, workers and popups:** every `frame-attached` and
  `worker-created`/`popup-opened` MUST have a matching detach/close event or an
  explicit unknown. Every worker, frame and popup URL MUST be present in the
  source or route universe. A worker's dynamic imports and nested streams MUST
  be followed by the source and event families, not ignored as child traffic.
- **Bounded capture:** an unbounded stream MAY be stopped deliberately. The
  stopping reason and the missing suffix MUST be recorded; the resulting
  capture is not complete.

## 8. Sources

### 8.1 Source records

`evidence/service-inventory.json#/sources[]` MUST use the producer kinds
`script`, `source`, `inline`, `capture` and `response`. Each entry records
`path`, `kind`, `bytes` and `sha256`; an entry backed by a URL also records
`url`. The source tree in `source/` contains the authored and published files;
it is not a substitute for the scanned-source record. The inventory entry MUST
also record its provenance and read state; the existing
`path`/`kind`/`bytes`/`sha256` entry is a record of what was scanned, not of
what was accounted for.

The source universe MUST contain:

- every authored source file supplied for the target, including configuration,
  templates and source maps;
- every script, worker and module referenced or loaded by the captured pages;
- every inline script body in the captured DOM;
- every dynamic import, `new Worker` target and `importScripts` target;
- every captured script or response body that is executed or interpreted as
  code; and
- every published static asset that participates in the rendered application.

Each entry MUST record `path`, `kind`, `bytes`, `sha256`, provenance and a read
state. Duplicate content MUST retain every distinct path; deduplicating by
digest MUST NOT erase a source location.

### 8.2 Static source coverage

`evidence/source-analysis.json#/coverage` exposes `files_scanned`,
`bytes_scanned`, `files_skipped` and `truncated`. Every candidate file offered
to the analyser MUST be either scanned or explicitly classified as non-code.
The recorded counts MUST account for every candidate; `truncated` MUST be false;
no parse error may be omitted. A file that is too large, binary, non-UTF-8,
unreadable or unparsable is a blocking gap when it can carry executable code.

`internals.services.coverage.scripts_scanned` is an inventory count, not a
source denominator. A positive `scripts_scanned` value MUST NOT be used to
claim that every source was read.

Every referenced script, worker and inline body MUST be read, and every dynamic
import target MUST be resolved or recorded as an unknown. A network request for
a script whose body was not read is a gap even when another script was scanned.
Source-map coverage counts only when the map is present and maps to the
delivered bytes.

If no authored source tree is supplied, the published-asset closure MAY serve as
the source universe only when every loaded script, worker, inline body and
source map is retained. The package MUST state that authored source was not
available. A minified asset without a source map does not become complete by
being present in `source/`.

The source condition is true only when the source universe is finite, every
candidate is accounted for, every code-bearing file is read and parsed, every
reference is resolved, and no source was dropped, skipped or truncated.

## 9. Server Paths

### 9.1 Source-side records

`evidence/source-analysis.json#/routes[]` carries the route fields in Section
5.3. `evidence/source-analysis.json#/outbound[]` carries the literal outbound
calls found in source, with `kind`, `method`, `url`, `file` and `line`. Its
`kind` is one of `fetch`, `http-client`, `xhr`, `websocket`, `eventsource` and
`beacon`.

`evidence/source-analysis.json#/functions[]` carries `name`, `signature`, `file`
and `line`. `calls[]` carries `name`, `file`, `line` and `function`; `errors[]`
carries `kind`, `status`, `message`, `file`, `line` and `function`.

The server-path universe MUST contain, when a server exists:

- every route, its method and path pattern;
- every handler, middleware and server-side dynamic import that can serve a
  route;
- every outbound call made by server code, including `fetch`, HTTP clients,
  database clients, queues, SDKs and provider clients;
- every error, status and fallback path that changes the response; and
- every static-file or catch-all route that can answer a request.

### 9.2 Server evidence

`behavior.server.coverage.observed` MUST equal the number of observed API
transactions in scope, `behavior.server.coverage.matched` MUST equal
`behavior.server.coverage.observed`, and `behavior.server.unmatched` MUST be
empty. Every handler MUST have a source location, and every outbound call MUST
be reachable from a handler or an explicitly identified background job.

The server condition is true only when the server domain is either fully mapped
or proved not applicable. A backend visible in browser traffic but absent from
the source tree is `unknown`. A server-side provider call behind a proxy, worker
or backend is `unobserved` until server evidence includes it; browser traffic
cannot prove its absence.

## 10. Services and AI

### 10.1 Service records

`evidence/service-inventory.json#/calls[]` uses the call kinds `network`,
`websocket`, `worker`, `outbound`, `dynamic-import`, `source` and
`source-model`. Every call carries `kind`, `host`, `provider`, `provider_name`,
`ai`, `assumed`, `models`, `count` and `pointer`. Conditional fields are
`method`, `url`, `status` and `resource_type` for network-shaped calls;
`file`, `line`, `function`, `snippet` and `confidence` for source-shaped calls;
`model` for model-only calls; `same_origin` and `ai_signals` for an assumed
same-origin signal; `capture_pointers` for captured transactions; and
`direction`, `request_excerpt` and `response_excerpt` where the producer has
them. A field that the producer did not observe MUST be absent, not filled with
a placeholder.

`evidence/service-inventory.json#/providers[]` carries `id`, `name`, `kind`,
`hosts`, `models`, `calls`, `observed` and `static`.
`evidence/service-inventory.json#/unknowns[]` carries `host`, optional `model`,
optional `provider`, `provider_name`, `why`, `assumption` and `calls`.

The service universe MUST include every communication path that can carry a
message to another system:

- every observed request, including same-origin API, external HTTP, WebSocket,
  EventSource/SSE and beacon traffic;
- every captured response body and stream frame that can carry a provider or
  model signal;
- every static outbound call found in source;
- every worker, dynamic import, service worker and inline script; and
- every provider, gateway or unknown host referenced by the target's code.

`ai = false` is permitted only for a call classified as a known non-AI service.
An unknown host, an unclassified model, a gateway with a hidden upstream, an
AI-shaped payload, an AI stream frame or an AI-reference in code is `unknown`
and MUST be a blocking gap. It MUST NOT be silently classified as non-AI.

### 10.2 `service-absence:ai`

`evidence/service-inventory.json#/absence` carries `status`, `confirmed`,
`ai_calls`, `service_calls`, `total_calls`, `capture_status`,
`missing_sections`, `events_retained`, `scripts_scanned`, `denominators`,
`gaps`, `unknowns` and `why`.

The status `observed-absent` is permitted only when every condition in this
table holds:

| Condition    | Required evidence                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| Capture      | `capture.completeness.status = complete`; `missing_sections` and `truncated_sections` empty; `equality_eligible` true |
| Events       | All eight families selected; `events.dropped = 0`; omissions empty; no truncated or unfinished stream                 |
| Actions      | Every action `completed`; `coverage.denominators.actions.complete` true                                               |
| Routes       | `coverage.denominators.routes.complete` true; source/API routes mapped; route sweep set-equal                         |
| Sources      | Source condition from Section 8; `coverage.denominators.sources.complete` true                                        |
| Server paths | `behavior.server.unmatched` empty; observed equals matched; server condition from Section 9                           |
| Services     | `absence.ai_calls = 0`; no gateway, unknown host/model or unclassified AI signal in scope                             |
| Ledger       | No gap or unknown entry; `closure.ratio` exactly 1; every claim evidence resolves                                     |
| Gate         | `gate.status = complete`; no violations and no unaccounted denominator item                                           |

The claim's scope MUST name the captured client traffic, the scanned sources
and the server paths that were inspected. If server paths are not complete,
`server-side-provider-calls` is a blocking unknown and the status is `unknown`;
it MUST NOT be `observed-absent`.

The three inventory statuses are:

- `observed-absent`: every condition above holds and no AI evidence exists.
- `falsified`: at least one AI call, gateway, unknown host/model or AI signal
  exists in the evidence scope. The service-call claims carry the positive
  evidence.
- `unknown`: any required condition is missing, incomplete, truncated,
  unmatched or unobserved. The claim MUST list the blocking gap and resolution.

The ledger entry `service-absence:ai` and claim `web.service-absence.ai` are
emitted only when `absence.ai_calls = 0`. With a `falsified` inventory no
absence claim is emitted; the positive `service-call` claims are the evidence.
The `service-absence:ai` entry is `covered` for `observed-absent` and `gap` for
`unknown`.

No absence claim may be rendered as an unqualified global statement such as
"this application uses no AI". It MUST carry its scope and its unknowns.

## 11. When `complete` Is Allowed

### 11.1 Capture-complete

`capture.completeness.status = complete` is allowed only for the producer-local
scenario when Sections 4, 6 and 7 hold for every requested section and step. It
does not authorise a blueprint-complete package, and it MUST NOT be copied into
the blueprint gate as if it were package completeness.

### 11.2 Ledger and gate

`ledger.json` has `schema`, `schema_version`, `ceiling`, `denominators`,
`entries` and `closure`. Set equality is required: every denominator item has
exactly one entry in its class; an extra entry is as wrong as a missing one.

`closure.ratio` is `covered / (covered + gap)`, rounded to four decimals by
`round4`; when `covered + gap` is zero the ratio is 0. `out_of_scope` is
excluded from that fraction. `out_of_scope` entries need a reason and are
capped at `OUT_OF_SCOPE_SHARE = 0.1`, with at most
`floor(total items * 0.1)` entries across the ledger.
`ledger.denominator.empty`, `ledger.denominator.mismatch`,
`ledger.item.unknown` and `ledger.out_of_scope.exceeded` are violations.

`blueprint.json#/gate` reports `ok`, `status`, `coverage` and a `violations`
count. `gate.status` is `complete` only when the gate has no violation and
`gate.coverage === 1`; otherwise it is `partial` when coverage or claims are
positive, and `open` otherwise. The gate MUST fail closed: an unreadable file,
budget exhaustion, unresolved pointer, unmatched request or unclassified
service is a gap. `gate.violations` MUST NOT be downgraded to warnings to reach
`complete`.

### 11.3 Blueprint-complete

A package may report `complete` only when all of the following are true:

1. The capture is capture-complete under Section 11.1.
2. The route, action, event, source, server and service universes are complete
   under Sections 5 through 10.
3. Every denominator item is covered or explicitly out of scope with a proof.
4. Every claim has resolving evidence, a declared ceiling and a falsifier.
5. The ledger has no gap entry; `closure.ratio` is exactly 1.
6. `ledger.json` and `blueprint.json#/closure` agree; `gate.status = complete`
   and `gate.coverage === 1`.
7. Every packaged evidence hash resolves against the bytes that were compiled.
8. The package is reproducible from the same inputs and produces the same
   content digest.

`partial` or `open` packages MAY be produced for diagnosis, but they MUST be
labelled as such and MUST NOT be presented as a complete blueprint. Counts,
percentages, route coverage and source volume are evidence; none of them may
substitute for a missing universe item.

## 12. Verification Checklist

Before a package is called complete, a verifier MUST run and retain all of:

- schema validation of the capture, route inventory, route sweep, source
  analysis, service inventory and ledger;
- hash and pointer resolution for every packaged evidence reference;
- the Section 4 profile check against `scenario` and the step artifacts;
- the action count, step count, step status and step-range checks;
- the journal invariants and the network/stream transaction checks;
- route set equality, render success and same-origin API mapping;
- source closure, parse coverage and reference resolution;
- server route/handler/outbound mapping and the static-only proof if used;
- service classification, unknown/gateway accounting and the
  `service-absence:ai` table;
- `gate.status`, `gate.coverage`, `closure.ratio` and the absence-gap listing;
- reproducibility of the package from its pinned inputs.

A verifier that cannot run a check MUST report it as unverified. It MUST NOT
report the package as complete on the strength of a check it did not run.

## 13. Non-Goals

- This document does not implement a scanner, capture provider, route crawler,
  source analyser, gate or generator change. It defines the contract those
  components must meet.
- It does not claim that every possible user journey or future application
  state has been observed. Completeness is always relative to the declared,
  enumerated universe, and the package MUST state that boundary.
- It does not claim that a provider's answer, model choice or backend behaviour
  was observed when only the client call was seen.
- It does not authorise storing secret values. Redacted values, digests and
  provenance are evidence; raw secrets are not.
- It does not replace the browser action schema or the claim-compiler ceiling
  rules; it references them.

## 14. Conformance Status at Publication

This section lists deviations that exist in the current implementation. Each
row is a blocking deviation from the contract, not a description of an
accepted alternative. The spec was written without changing any scanner,
capture, gate or generator code.

| Requirement                                          | Current implementation                                                                                                                                                                                        | Verified gap                                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Full capture profile (§4)                            | `serviceInventory` treats a capture as complete from `capture.completeness.status` and empty `missing_sections` only                                                                                          | Event-family, network-content, artifact, screenshot, limits, navigation/transaction and `equality_eligible` requirements are not enforced |
| Capture-complete gate (§11.1)                        | `captureCompletenessUnits` accepts a non-complete status with retained events and no missing non-event section                                                                                                | A truncated or incomplete capture can become a non-blocking capture-completeness entry                                                    |
| Every HTML page is a route (§5.1)                    | `siteRouteInventory` keeps only `index.html` and `*/index.html`                                                                                                                                               | Non-index `*.html` pages are absent from the route universe                                                                               |
| Source/API routes in the route universe (§5.1, §5.4) | `internals.routes` merges `evidence/web-analysis.json#/route_inventory/routes` and `surface/site-routes.json` only                                                                                            | `evidence/source-analysis.json#/routes` is not in the route ledger; `web.route-scan` has no API routes                                    |
| Route merge cap (§5.1)                               | `internals.routes` passes the merged route list through `uniqueItems(..., 1000)`                                                                                                                              | A target with more than 1000 distinct routes is silently capped, and same-subject routes can lose a method/source                         |
| Route sweep set equality (§5.2, §5.4)                | `routeSweepUnits` trusts `summary.total`, `summary.ok` and `summary.failed`; no route sweep is not a blocking claim                                                                                           | A sweep can disagree with the inventory and still be covered; absence of the sweep is not a route gap                                     |
| Route render provenance (§5.2)                       | `siteRouteInventory` copies `step.status` into `rendered.status` for a step sweep, while a browser sweep carries the HTTP status                                                                              | `rendered.status` is not guaranteed to be an HTTP status, and `rendered.error`/`rendered.attempts` are absent in the step form            |
| Dynamic routes and pre-navigation URLs (§5.1)        | `routeFromFile` rewrites a Next route group `(group)` to `:param`; `[id]` placeholders stay literal; `webRouteItems` uses `steps[].after_url`, not `before_url`                                               | Unresolved `[id]` placeholders and `before_url` document targets are not accounted for                                                    |
| Server-path denominator (§5.3, §9.2)                 | `behavior.server` exists only if routes or outbound exist; `behavior.server.unmatched` is informational                                                                                                       | No server denominator, no static-only proof and no gate violation for `unmatched`                                                         |
| Observed API scope (§9.2)                            | `observedApiRequests` keeps `fetch`/`xhr` or paths under `/api`                                                                                                                                               | Same-origin API calls with other resource types or paths are not mapped                                                                   |
| Action completeness (§6)                             | `coverage.denominators.actions` compares action count; `step` is a separate ledger class with 7 entries in the REA package                                                                                    | There is no action denominator in `ledger.json`; failed steps are not independently a gate violation                                      |
| Step and event ranges (§6, §7.2)                     | The capture schema checks unique sequences, known step indices and network-content references                                                                                                                 | Contiguous `1..retained` sequences, step-range partitioning and empty-range rules are not validated                                       |
| Event families and journal completeness (§7.2)       | `events.dropped`/`events.omissions` can influence producer completeness; no gate requires zero drops                                                                                                          | All-family selection, zero drops, empty omissions and event completeness are not a gate condition                                         |
| Network transaction/body completeness (§7.3)         | `networkFromEvents` merges transactions and marks only `request-failed`; bodies and terminal states are not required                                                                                          | Terminal-event uniqueness, captured bodies, headers and unavailable states are not gated                                                  |
| Streaming framing (§7.4)                             | Capture emits `websocket-*`, `frame-*`, `worker-*`, `popup-*` and `download-cancelled` events                                                                                                                 | Open/close pairing, frame boundaries, truncation, SSE completion, binary payloads and download closure are not gated                      |
| Source universe (§8)                                 | `analyzeProjectSource` scans `SOURCE_FILE_PATTERN` (JS/TS); `sourceTexts` scans its `TEXT_EXTENSIONS`; both have caps                                                                                         | HTML/config/template/source-map closure is not a source denominator; skipped or truncated files are not blocking                          |
| Source provenance (§8.1)                             | `serviceInventory` writes only `path`, `kind`, optional `url`, `bytes` and `sha256` for each `sources[]` entry                                                                                                | The entry has no provenance or read state, so a scanned path cannot prove that its code was read and parsed                               |
| Source denominator (§8.2)                            | `coverage.denominators.sources` may report `expected: 6`, `observed: 29`, `complete: true` when `scripts_scanned` exceeds `script_requests`                                                                   | A positive source denominator does not establish the contract's source closure                                                            |
| Source caps and duplication (§8.1)                   | `inlineScripts` caps at 100, `captureScripts` at 200, `sourceTexts` at 2000 files/20 MiB; `serviceInventory` deduplicates by digest                                                                           | Capped sources disappear without a gap; duplicate paths with equal content lose their distinct location                                   |
| Source-analysis caps (§8.2)                          | `analyzeProjectSource` caps at 1500 files, 512 KiB per file and 16 MiB, then slices routes/outbound/functions/calls/errors/events                                                                             | Array caps can truncate the record while `coverage.truncated` stays false; `files_skipped` is recorded but does not block                 |
| Bundle source caps (§8.2)                            | `Bundle#addTree` for `source/web/project` uses 4000 files/64 MiB and records `added.omitted`                                                                                                                  | Omitted project source is a bundle limit, not a source-universe denominator                                                               |
| Service universe (§10.1)                             | `serviceInventory` skips same-origin requests without AI signals, non-AI worker/dynamic/WS traffic and `IGNORED_HOSTS`                                                                                        | Not every communication path is inventoried; omitted same-origin and ignored-host calls are not gaps                                      |
| Service source selection (§10.1)                     | `serviceSources` filters JS extensions and only records AI/provider signals; `sourceMeta` deduplicates by digest                                                                                              | Non-AI source references and distinct duplicate paths are not represented                                                                 |
| `service-absence:ai` scope (§10.2)                   | `absence.status` can be `observed-absent` while `absence.unknowns` still lists `server-side-provider-calls` or `unscanned-script-bodies`                                                                      | §10.2 requires complete server and source paths; the current package claims absence without them                                          |
| `falsified` absence representation (§10.2)           | `serviceUnits` emits `service-absence:ai` only when `absence.ai_calls = 0`; positive calls are separate `service-call` entries                                                                                | A `falsified` inventory has no `service-absence:ai` entry or claim, although the inventory status exists                                  |
| Ledger denominator coverage (§11.2)                  | The web ledger classes are `asset`, `dom-node`, `request`, `route`, `capture-completeness`, `route-sweep`, `service-call`, `service-absence`, `step`, `visual-pixels`, `worker-negotiation` (plus `evidence`) | There are no ledger denominators for server paths, source closure, event families or actions                                              |
| Gap blocking flag (§11.2)                            | `webEntries` sets `gap.blocking = false` on every web gap; the gate does not read that flag and closes on `closure.ratio`                                                                                     | A gap's `blocking` flag is not the authority; a gap lowers `closure.ratio` even while the record says non-blocking                        |
| Exact ratio closure (§11.2)                          | `closure()` rounds `covered / (covered + gap)` to four decimals                                                                                                                                               | A near-closed ledger can round to `1`; `gate.coverage === 1` is not proof of exact set closure                                            |
| Empty denominator handling (§11.2)                   | `webDenominators` maps an empty class to `items: 1` and adds a non-blocking `keine Beobachtung` gap                                                                                                           | An empty route/asset/DOM/request universe is not recorded as a not-applicable proof and is not a violation                                |
| Observed source-file closure (§8.2)                  | `analyzeProjectSource` counts a file as skipped when it is unreadable, too large or non-text, but keeps `coverage.truncated = false` for the per-array slices                                                 | A skipped code-bearing file and a sliced-out route/outbound/function/event can disappear without `coverage.truncated` becoming true       |

Until these deviations are closed, a package may be structurally useful but
MUST NOT be described as satisfying this capture contract. Closing a gap
requires a scanner, capture, gate or generator change plus new evidence; editing
this table is not a substitute for either.

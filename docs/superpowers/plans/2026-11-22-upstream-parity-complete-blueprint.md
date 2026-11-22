# Upstream Parity and a Complete Blueprint Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring this fork onto `morluto/rea@main` (6.10.1) without losing the blueprint/Studio work, then make the blueprint consume the merged capture facts, inventory AI/service calls, close O1/O2, and re-prove the `https://rea.tools/` package byte for byte.

**Architecture:** Two tracks. Track A merges upstream and re-pins the fork-only blueprint surface (`ui/blueprint*`, Studio) onto the new runtime. Track B adds the producers the blueprint still lacks: a service/AI classifier fed by captured requests and shipped sources, a live Worker-negotiation probe, a PNG pixel differ, and a full-route sweep. Every new fact lands as a typed claim plus a ledger item, or as an explicit `assumed` gap; the gate stays fail-closed.

**Tech Stack:** Node.js 22/24/26 (`.nvmrc`), ESM, Vitest, Playwright/CDP through REA's `capture-browser-scenario`, Cloudflare Worker (`worker.mjs`), `node:zlib` PNG decoding, oxlint/oxfmt.

**Spec:** `docs/specs/blueprint/claim-compiler/spec.md`, plus the mission requirements in the 2026-11-22 conversation. Upstream reference: `morluto/rea@110b990c6` (6.10.1).

## Difference Ledger (facts this plan is based on)

These are measured, not inferred:

| Fact                         | Value                                                                                                                                                                                                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local branch / version       | `rea` at `007363109`, `6.9.0`, 59 commits ahead of merge-base `af062e7`                                                                                                                                                                                               |
| Upstream branch / version    | `upstream/main` at `110b990c6`, `6.10.1`, 1,596 commits ahead of the same merge-base                                                                                                                                                                                  |
| Local blueprint work         | 39 blueprint commits, 4 Studio commits, 58 tracked `ui/blueprint*` files                                                                                                                                                                                              |
| Your tree vs merge-base      | 104 files, +33,459 / −10 lines                                                                                                                                                                                                                                        |
| Upstream vs merge-base       | 4,135 files, +356,888 / −164,358 lines                                                                                                                                                                                                                                |
| Blueprint in upstream        | `git grep -il blueprint upstream/main` → **0 files**; upstream has **no `ui/` tree**                                                                                                                                                                                  |
| Upstream target-AI detection | **no built-in scanner**: `openai` appears in 2 source files, only as JSON-Schema dialect notes; `anthropic` appears in Claude Desktop config paths. The only LLM-aware surface is Fiddler Everywhere's external `AgentCalls` session source, which REA does not wrap. |
| Upstream AI-client verifiers | 11 `scripts/verify-*-client.mjs` files, all testing REA's own MCP registration in agent clients                                                                                                                                                                       |
| Supported agent clients      | 43 locally, 43 upstream (goose, kilo, grok_bot are already present locally)                                                                                                                                                                                           |

**Consequence:** upstream cannot be the reference for a blueprint that "works 100%", because it has no blueprint. It is the reference for the **runtime** (capture engine, analyzer, providers) on which the blueprint sits. The AI/LLM inventory is a new capability, not a port.

## Global Constraints

- Upstream ref is `110b990c687bdb498de0134dce8b49547983273a` (`110b990c6`) / package `6.10.1`. Do not merge a moving `main`: verify the fetched ref equals this commit and record it in the merge message.
- The real proof target stays `https://rea.tools/`. Do not substitute a fixture for the real package. A second target requires a user-supplied URL and, for authenticated pages, user-supplied credentials.
- The package is complete only when `gate.ok === true`, `gate.status === "complete"`, `coverage === 1`, ledger gaps `0`, and `open_questions` is empty. Until then it ships `partial` and names every gap.
- Claim rules: `observed` needs probe evidence; `derived` names its rule and inputs; `assumed` names the resolving probe and is `inferred-only`. Never invent a provider, model, call site, request, route, or pixel equality.
- Determinism: `bp.id` is `bp-${digest.slice(0, 16)}`; the ZIP timestamp comes from the caller-supplied `generatedAt`. Two builds over the same input must be byte-identical.
- No `git push`, no PR, and no rewrite of `rea`. Work on `integration/upstream-6.10.1`; the existing branch keeps its 59 commits.
- Prefix Node/npm commands with `PATH="/usr/local/bin:$PATH"` per `AGENTS.md`.
- Required checks: `npm run test:blueprint-evidence`, `npm run blueprint:check`, `npm run check:fast`.
- Current shipped package: 1,018 files, 13,623,941 bytes, SHA-256 `517ae04d0bda4029594668811e4c1727b307f431416affeb139e1ba630637351`, 626 claims (617 observed, 7 derived, 2 assumed), coverage `0.9968`, open `O1`/`O2`.

## Review Focus

Each line gets its test in the task named in parentheses.

1. **An AI-looking host outside the catalog** (for example a tenant-specific gateway such as `llm-gateway.example-corp.test`) must become an explicit `assumed` unknown with a ledger gap, never disappear from the inventory. A catalog provider with no body is a different case: known provider, `model: null`, `model_not_in_capture`. (Task 5)
2. **Encoded, truncated, or absent bodies** must not produce a model claim. A captured `content-encoding: gzip`, base64, or `body_state: not_captured` keeps `model: null` with a reason. (Task 5)
3. **Dynamic visual regions** (the GitHub star counter at `.nav-github-count`) must not make a pixel diff pass or fail falsely. The mask is measured from both live and rebuild DOM and recorded, not hand-tuned. (Task 7)
4. **Worker negotiation:** a connection timeout is a gap; `404`, `200`, `304`, and an HTML fallback are evidence. Absence of a probe is not evidence of absence. (Task 6)
5. **Capture completeness:** the shipped `evidence/web-capture.json` currently reports `completeness.status = "incomplete"` with `missing_sections: ["events"]`, while events are in fact retained. The gate must explain which missing sections are acceptable and which block an absence/equality claim. (Task 4)

---

### Task 1: Snapshot the working tree and create the integration branch

**Files:**

- Create (generated, not shipped): `.cache/upstream/pre-merge.patch`, `.cache/upstream/untracked.tar`
- Git only: branch `integration/upstream-6.10.1`

**Interfaces:**

- Consumes: current `rea` at `007363109`
- Produces: a clean branch whose HEAD contains all current tracked and untracked work

- [ ] **Step 1: Record the current tree**

```bash
git fetch --no-tags https://github.com/morluto/rea main:refs/remotes/upstream/main
test "$(git rev-parse upstream/main)" = "110b990c687bdb498de0134dce8b49547983273a"
mkdir -p .cache/upstream
git status --porcelain=v1 > .cache/upstream/pre-merge-status.txt
git diff > .cache/upstream/pre-merge.patch
git ls-files --others --exclude-standard > .cache/upstream/untracked.txt
if [ -s .cache/upstream/untracked.txt ]; then
  tar -cf .cache/upstream/untracked.tar -T .cache/upstream/untracked.txt
fi
```

Expected: the `test` for `upstream/main` passes (the full SHA matches); `pre-merge-status.txt` lists the same files as `git status --short`; the patch is non-empty.

- [ ] **Step 2: Create the integration branch**

```bash
git switch -c integration/upstream-6.10.1
```

Expected: `git branch --show-current` prints `integration/upstream-6.10.1`.

- [ ] **Step 3: Commit the snapshot locally**

```bash
git add -A
git commit -m "chore: snapshot blueprint work before upstream sync"
```

Expected: `git status --porcelain` is empty. Do not push.

- [ ] **Step 4: Verify recoverability**

```bash
git rev-parse HEAD
git rev-parse rea
git status --porcelain
git diff --stat rea..HEAD | tail -1
```

Expected: two different commits; `git status --porcelain` is empty; the last line names the snapshot (the same files as the pre-merge status, now committed). Do not expect `git diff rea..HEAD` to be empty: the snapshot commit is the difference from `rea`.

---

### Task 2: Merge upstream 6.10.1

**Files:**

- Modify: conflict set, expected in `package.json`, `vitest.config.ts`, `turbo.json`, `ui/server.mjs`, `README.md`, `docs/README.md`, `docs/.vitepress/documentation.ts`, `scripts/clean-build-output.mjs`
- Preserve: all `ui/blueprint*`, `artifacts/blueprints/rea-tools/**`, `dist/blueprint-1.0.0-corpus.zip`, `docs/specs/blueprint/**`

**Interfaces:**

- Consumes: `upstream/main` fetched in Task 1
- Produces: a tree where `upstream/main` is an ancestor of HEAD, and the blueprint surface still exists

- [ ] **Step 1: Merge without rewriting history**

```bash
git merge --no-ff upstream/main -m "merge: sync upstream rea 6.10.1 (110b990c6)"
```

Expected: merge stops on conflicts, or completes.

- [ ] **Step 2: Resolve with a fixed ownership rule**

- Shared runtime, analyzers, providers, CLI, MCP, tests, docs: take upstream.
- `ui/**`, `artifacts/blueprints/**`, `docs/specs/blueprint/**`, `dist/blueprint-1.0.0-corpus.zip`: keep ours.
- `package.json`, `vitest.config.ts`, `turbo.json`: union; both sides' scripts/projects remain.

Expected: `git diff --name-only --diff-filter=U` is empty.

- [ ] **Step 3: Install the locked dependency set**

```bash
PATH="/usr/local/bin:$PATH" npm ci
```

Expected: exit 0. If the lockfile conflicts, resolve it from upstream and re-run; do not use `npm install`.

- [ ] **Step 4: Build**

```bash
PATH="/usr/local/bin:$PATH" npm run build:cached
```

Expected: exit 0. If the build fails, fix at most two rounds; if it still fails, stop and report instead of starting Task 4.

- [ ] **Step 5: Prove the merge**

```bash
git rev-list --count upstream/main..HEAD
git status --porcelain
```

Expected: `0` and empty output.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "merge: resolve upstream 6.10.1 integration"
```

---

### Task 3: Re-pin the blueprint surface

**Files:**

- Modify: `package.json`, `vitest.config.ts`, `ui/server.mjs`
- Test: `ui/blueprint-build.test.mjs`

**Interfaces:**

- Consumes: merged tree from Task 2
- Produces: `npm run blueprint:build`, `blueprint:check`, `blueprint:fidelity`, `blueprint:verify`, `test:blueprint-evidence`, and vitest projects `ui-evidence` / `ui-runtime`

- [ ] **Step 1: Write the failing surface test**

In `ui/blueprint-build.test.mjs`, add:

```js
test("the fork keeps its blueprint commands and test projects", async () => {
  const pkg = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  for (const name of [
    "blueprint:build",
    "blueprint:check",
    "blueprint:fidelity",
    "blueprint:verify",
    "test:blueprint-evidence",
  ]) {
    assert.equal(typeof pkg.scripts?.[name], "string", name);
  }
  const vitest = await readFile(
    new URL("../vitest.config.ts", import.meta.url),
    "utf8",
  );
  assert.match(vitest, /"ui-evidence"/);
  assert.match(vitest, /"ui-runtime"/);
});
```

`readFile` is already imported by `ui/blueprint-build.test.mjs`; this test adds no import.

- [ ] **Step 2: Run it and verify it fails for the right reason**

```bash
PATH="/usr/local/bin:$PATH" npx vitest run --project ui-evidence ui/blueprint-build.test.mjs -t "fork keeps"
```

Expected before the fix: FAIL on the first missing script. If it passes, the merge already preserved the surface; skip Step 3.

- [ ] **Step 3: Restore the union**

Re-add the five scripts from `rea:package.json` and the two projects from `rea:vitest.config.ts` without dropping upstream scripts or projects.

- [ ] **Step 4: Run the surface and corpus checks**

```bash
PATH="/usr/local/bin:$PATH" npm run test:blueprint-evidence
PATH="/usr/local/bin:$PATH" npm run blueprint:check
```

Expected: 0 failed tests; archive SHA matches `dist/blueprint-1.0.0-corpus.zip`.

- [ ] **Step 5: Commit**

```bash
git add package.json vitest.config.ts ui/blueprint-build.test.mjs
git commit -m "test(blueprint): pin the fork surface across the upstream merge"
```

---

### Task 4: Consume merged capture facts and completeness

**Files:**

- Modify: `ui/blueprint/analysis.mjs` (`normaliseEvidence`, `factsOf`, `unitsOf`), `ui/blueprint/denominators/web.mjs`, `ui/blueprint/package-parts.mjs`
- Test: `ui/blueprint/analysis.test.mjs`, `ui/blueprint/denominators/web.test.mjs` (create if absent)

**Interfaces:**

- Consumes: `buildBlueprint`'s `built` record with `normalized_result` fields from `capture-browser-scenario`: `steps[].artifacts`, `events.items`, `completeness`, `limitations`
- Produces: `facts.capture_completeness` and one claim/ledger item per captured section; `toAnalysis(built, ctx)` signature unchanged

- [ ] **Step 1: Write the completeness test**

Fixture: a capture with `completeness: { status: "incomplete", missing_sections: ["events"] }` and `events.items.length > 0`.

Assert:

```js
const analysis = toAnalysis(built, {
  kind: "web",
  target: "https://example.test/",
});
const completeness = analysis.claims.find((claim) =>
  claim.id.includes("capture-completeness"),
);
assert.equal(completeness.kind, "derived");
assert.match(completeness.derivation.rule, /events/);
assert.equal(
  analysis.ledger.some(
    (entry) => entry.class === "capture-completeness" && entry.status === "gap",
  ),
  true,
);
```

Then a second fixture with `status: "complete"` and no missing sections asserts `status === "covered"`.

- [ ] **Step 2: Run it**

```bash
PATH="/usr/local/bin:$PATH" npx vitest run --project ui-evidence ui/blueprint/analysis.test.mjs -t "capture completeness"
```

Expected: FAIL because no such claim exists.

- [ ] **Step 3: Implement the derived claim**

Add to `factsOf`:

```js
capture_completeness: {
  status: built?.capture?.completeness?.status ?? null,
  missing_sections: [...(built?.capture?.completeness?.missing_sections ?? [])],
  event_count: Array.isArray(built?.capture?.events?.items) ? built.capture.events.items.length : 0,
  limitations: [...(built?.capture?.limitations ?? [])],
},
```

In `unitsOf`, add one `derived` claim `web.capture-completeness` whose rule is `capture.completeness`, whose inputs are the claim ids of the event and step claims, and whose ledger entry is `gap` when a missing section is not `events` or when `events` is missing and `event_count === 0`. When `events` is missing but `event_count > 0`, the entry is `covered` with the limitation text `events retained outside the completeness section`.

- [ ] **Step 4: Add the section claims**

The capture record is not flat. Use the producer's real paths:

- requests and responses: `events.items[*]` where `kind` is `request`, `response`, `network-content`, `request-finished`, or `frame-navigated`;
- console and page errors: `events.items[*]` where `kind` is `console` or `page-error`;
- WebSocket frames: `events.items[*]` where `kind` is `websocket` (absent for `rea.tools`);
- DOM, accessibility, screenshot, URL, history, storage: `steps[*].artifacts.<name>` where `state === "captured"`;
- workers, scripts, frames, popups, downloads: their recorded event or step artifact, whichever the producer emitted.

For each present section add one `observed` claim citing the exact pointer (`/events/items/<i>` or `/steps/<i>/artifacts/<name>`). For each section the capture options requested but the producer did not emit, add one `assumed` claim with `resolution` naming the capture option that would produce it. Do not add claims for fields the producer never emitted.

- [ ] **Step 5: Run the suite**

```bash
PATH="/usr/local/bin:$PATH" npm run test:blueprint-evidence
```

Expected: 0 failed. The corpus fixture's expected verdict may change; update `ui/blueprint/corpus/web-fixture/expected.json` only for a **new** completeness reason, never to hide a failure.

- [ ] **Step 6: Commit**

```bash
git add ui/blueprint/analysis.mjs ui/blueprint/denominators/web.mjs ui/blueprint/package-parts.mjs ui/blueprint/analysis.test.mjs ui/blueprint/corpus/web-fixture/expected.json
git commit -m "feat(blueprint): account for capture completeness as a claim"
```

---

### Task 5: AI and service inventory

**Files:**

- Create: `ui/blueprint/services.mjs`, `ui/blueprint/services.test.mjs`, `ui/blueprint/denominators/services.mjs`
- Modify: `ui/blueprint/analysis.mjs`, `ui/blueprint/denominators/web.mjs`, `ui/blueprint/render.mjs`, `ui/blueprint/package-parts.mjs`

**Interfaces:**

- `export const AI_PROVIDERS` — array of `{ id, label, hosts, paths, modelFields, modelInPath }`
- `export function classifyService(url, { requestBody, responseBody, headers } = {}) -> { kind, provider, model, modelSource, confidence, reason }`
- `export function serviceCalls({ requests, sources }) -> Array<{ method, url, provider, model, modelSource, callSite }>`
- `export function serviceItems(facts) -> Array<{ subject, pointer, source }>` in `denominators/services.mjs`

**Rules:**

- `provider` is set only from an exact host suffix and an exact path pattern in `AI_PROVIDERS`; a path-only match on `localhost`/`127.0.0.1` needs the provider's response shape, otherwise `provider: null`, `kind: "unknown-local-service"`.
- `model` precedence: response JSON `model` → request JSON `model` → URL model (`/models/<model>:generateContent`, `/deployments/<model>/`) → literal `model` within the same `fetch`/client call in a shipped source → `null`.
- `modelSource` is one of `response-json`, `request-json`, `url-path`, `source-literal`, `null`.
- `callSite` is `{ file, line }` from `extractOutboundCalls` when the URL literal matches; otherwise `null`.
- Absence (`web.service.ai-absence`) is `derived` only when the capture completeness claim is covered **and** every captured script source was scanned. Otherwise it is `assumed` with a ledger gap.

- [ ] **Step 1: Write the classifier tests**

```js
test("OpenAI response model is observed", () => {
  const result = classifyService("https://api.openai.com/v1/chat/completions", {
    responseBody: '{"model":"gpt-4o-2024-08-06"}',
    headers: { "content-type": "application/json" },
  });
  assert.equal(result.provider, "openai");
  assert.equal(result.model, "gpt-4o-2024-08-06");
  assert.equal(result.modelSource, "response-json");
});

test("Anthropic request model is observed", () => {
  const result = classifyService("https://api.anthropic.com/v1/messages", {
    requestBody: '{"model":"claude-sonnet-4-5"}',
  });
  assert.equal(result.provider, "anthropic");
  assert.equal(result.modelSource, "request-json");
});

test("Gemini model comes from the path", () => {
  const result = classifyService(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
  );
  assert.equal(result.provider, "google-gemini");
  assert.equal(result.model, "gemini-2.5-pro");
  assert.equal(result.modelSource, "url-path");
});

test("a catalog provider without a body keeps the model unknown", () => {
  const result = classifyService("https://api.mistral.ai/v1/chat/completions");
  assert.equal(result.provider, "mistral");
  assert.equal(result.model, null);
  assert.equal(result.reason, "model_not_in_capture");
});

test("an unlisted AI-looking host stays an explicit unknown", () => {
  const result = classifyService(
    "https://llm-gateway.example-corp.test/v1/chat/completions",
  );
  assert.equal(result.kind, "service");
  assert.equal(result.provider, null);
  assert.equal(result.reason, "provider_not_in_catalog");
});
```

Add one test for each of: `azure-openai` (`/openai/deployments/<name>/chat/completions`), `openrouter`, `ollama` (`/api/chat`), `unknown-local-service`, and a source literal:

```js
const calls = serviceCalls({
  requests: [],
  sources: [
    {
      path: "assets/app.js",
      text: 'fetch("https://api.openai.com/v1/chat/completions", { body: JSON.stringify({ model: "gpt-4.1-mini" }) })',
    },
  ],
});
assert.equal(calls[0].model, "gpt-4.1-mini");
assert.deepEqual(calls[0].callSite, { file: "assets/app.js", line: 1 });
```

- [ ] **Step 2: Run them**

```bash
PATH="/usr/local/bin:$PATH" npx vitest run --project ui-evidence ui/blueprint/services.test.mjs
```

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement `services.mjs`**

Reuse `extractOutboundCalls` from `./outbound.mjs`; do not add a second URL parser. Export the existing `argumentText` helper from `outbound.mjs` (it already bounds a call's argument list) and use it for the source-literal model lookup; do not duplicate its quoting/depth logic. Bound the provider table to the hosts listed in `AI_PROVIDERS`; an unlisted host is `kind: "service"` with `provider: null`.

- [ ] **Step 4: Wire the claims and denominator**

In `analysis.mjs`, emit:

- one `observed` claim per captured third-party request: `web.service.<host>` with the request pointer and the call site when known;
- one `observed` or `derived` claim per AI call: `web.service.ai.<provider>` with model and `modelSource`;
- the `web.service.ai-absence` claim described above.

In `denominators/services.mjs`, enumerate every captured third-party request and every literal outbound call as one ledger item. A request with no call site is `covered` by the request pointer; a literal with no request is `covered` by the source pointer; a host that matches no catalog entry is `covered` as `service` or `gap` as `unknown-local-service`.

When a captured AI request has no call site, add a second ledger item `web.service.call-site.<host>` as a `gap` with `why: "call_site_not_in_source_or_initiator"` and an `assumed` claim whose resolution is "export the captured script sources and match the literal URL, or record the CDP initiator URL/line". This is the "where is it called" question and it must not be answered by silence.

- [ ] **Step 5: Test the absence rule**

- Complete capture, all scripts scanned, no AI host → `derived` absence claim, ledger `covered`.
- Incomplete capture → `assumed` absence claim, ledger `gap`, `open_questions` includes `AI-SERVICE-ABSENCE`.
- Unknown AI host with no body → `assumed` claim, ledger `gap` (this is Review Focus 1).
- Gzip body with no decoded text → `model: null`, `reason: "body_encoded_not_decoded"` (Review Focus 2).

- [ ] **Step 6: Run the full suite**

```bash
PATH="/usr/local/bin:$PATH" npm run test:blueprint-evidence
```

Expected: 0 failed. The `rea.tools` package must now carry the absence claim with its inputs, or a gap if the capture is not complete.

- [ ] **Step 7: Commit**

```bash
git add ui/blueprint/services.mjs ui/blueprint/services.test.mjs ui/blueprint/denominators/services.mjs ui/blueprint/analysis.mjs ui/blueprint/denominators/web.mjs ui/blueprint/render.mjs ui/blueprint/package-parts.mjs
git commit -m "feat(blueprint): inventory AI and third-party service calls"
```

**Boundary:** a hermetic fixture proves classification, not live-provider behavior. Do not claim a real OpenAI/Anthropic/Gemini call was observed unless a real target produced it. If the user later supplies an AI-using URL, rerun the same pipeline and add the live evidence; do not fabricate it.

---

### Task 6: Close O1 with a live Worker-negotiation probe

**Files:**

- Create: `ui/blueprint/probes/worker-negotiation.mjs`, `ui/blueprint/probes/worker-negotiation.test.mjs`
- Modify: `ui/blueprint.mjs` (the O1 block at the `worker.mjs` check), `scripts/blueprint-fidelity.mjs`

**Interfaces:**

- `export async function probeWorkerNegotiation({ origin, fetchImpl = fetch, timeoutMs = 10000 }) -> { checks: Check[] }`
- `Check = { id, method, accept, status, contentType, vary, link, bodySha256, bytes, fallback }`

**Checks (seven, each one ledger item):**

0. `GET /` with `Accept: text/markdown` first, to obtain the `ETag` used by check 6. Record it; do not hard-code the live value.
1. `GET /` with `Accept: text/markdown` → `200`, `text/markdown`, `Vary: Accept`, `Link: </index.md>; rel="alternate"; type="text/markdown"`.
2. `HEAD /` with `Accept: text/markdown` → same status/headers, empty body.
3. `GET /` with `Accept: text/html` → `200`, `text/html`.
4. `GET /` with `Accept: text/html, text/markdown;q=0.9` → `text/html` (HTML wins ties).
5. `GET /` with `Accept: */*` → `text/html`.
6. `GET /` with `Accept: text/markdown` and `If-None-Match: <etag>` → `304`, same `Content-Type`.
7. `GET /` with `Accept: text/markdown` and `Range: bytes=0-99` → record `200` (current live behavior; a `206` is also accepted).

Plus one fallback check: a route without an `.md` sibling returns `text/html` with `200`.

- [ ] **Step 1: Write the probe test with a local `node:http` fixture**

The fixture implements the same rules as `worker.mjs` (`prefersMarkdown`, `advertiseMarkdown`, `htmlFallback`). For each check, assert the recorded `status`, `contentType`, `vary`, and `link`. Assert that `GET` and `HEAD` bodies hash differently only when the body is non-empty.

- [ ] **Step 2: Run it**

```bash
PATH="/usr/local/bin:$PATH" npx vitest run --project ui-evidence ui/blueprint/probes/worker-negotiation.test.mjs
```

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the probe**

Use `fetchImpl` with `AbortSignal.timeout(timeoutMs)`. Do not follow redirects silently: record `redirected` and the final URL. Do not send cookies or authorization headers. Keep the response body bytes bounded to 64 KiB per check; the markdown body is 12,995 bytes live, so 64 KiB is sufficient and still bounded.

- [ ] **Step 4: Wire it into the package**

In `buildBlueprint`, when `source/web/project/worker.mjs` and `wrangler.toml` exist **and** the run has a live origin, call `probeWorkerNegotiation`. Add `evidence/worker-negotiation.json` through `addJson`, one `observed` claim per check, and one ledger item per check. Add `worker-negotiation` to `probesFor(ctx.kind, built)` so the run ceiling is `executed` only when the probe ran. Replace the O1 `openQuestion` with the probe result:

- all checks recorded → no O1; the claim is `observed` with the probe evidence;
- connection error/timeout → keep O1, add `why` with the error and `how` with the retry command;
- partial results → keep O1, list the missing check ids.

- [ ] **Step 5: Prove the live values**

The probe must reproduce the values measured on 2026-11-22:

```text
GET  Accept: text/markdown                         -> 200 text/markdown; charset=utf-8, Vary: Accept, Link: </index.md>; rel="alternate"
HEAD Accept: text/markdown                         -> 200 text/markdown; charset=utf-8
GET  Accept: text/html                             -> 200 text/html
GET  Accept: text/html, text/markdown;q=0.9        -> 200 text/html
GET  Accept: */*                                   -> 200 text/html
GET  Accept: text/markdown + If-None-Match         -> 304 text/markdown; charset=utf-8
GET  Accept: text/markdown + Range: bytes=0-99     -> 200 text/markdown; charset=utf-8 (no Content-Range)
```

Do not assert `206` as required; the live origin does not produce it for this route.

- [ ] **Step 6: Run the suite**

```bash
PATH="/usr/local/bin:$PATH" npm run test:blueprint-evidence
```

Expected: 0 failed; the O1 test asserts that a timeout keeps the gap and a complete probe removes it (Review Focus 4).

- [ ] **Step 7: Commit**

```bash
git add ui/blueprint/probes/worker-negotiation.mjs ui/blueprint/probes/worker-negotiation.test.mjs ui/blueprint.mjs scripts/blueprint-fidelity.mjs
git commit -m "feat(blueprint): probe live Worker markdown negotiation"
```

---

### Task 7: Close O2 with a measured pixel diff

**Files:**

- Create: `ui/blueprint/pixel.mjs`, `ui/blueprint/pixel.test.mjs`, `ui/blueprint/pixel-mask.mjs`
- Modify: `scripts/blueprint-fidelity.mjs`, `ui/blueprint/criteria.mjs`, `ui/blueprint.mjs` (the O2 block)

**Interfaces:**

- `export function decodePng(bytes) -> { width, height, rgba }` — 8-bit, non-interlaced, color type 2 (RGB) or 6 (RGBA); throw `PixelFormatError` otherwise.
- `export function diffPixels(expected, actual, { mask } = {}) -> { width, height, differing, ratio, bbox, exact }` — `mask` is `{ x, y, width, height }` in CSS pixels; pixels inside the mask are excluded from `differing`.
- `export async function measureMask({ url, browserPath, selector }) -> { x, y, width, height, dpr }` — uses `playwright-core`, same viewport `1280×900`, `deviceScaleFactor: 1`, locale `de-DE`, timezone `Europe/Berlin`.

- [ ] **Step 1: Write the pixel tests**

```js
test("identical images have no differing pixels", () => {
  const png = encodePng(2, 2, [255, 0, 0, 255 /* ... */]);
  assert.equal(diffPixels(decodePng(png), decodePng(png)).differing, 0);
});

test("one changed pixel is counted", () => {
  const left = decodePng(encodePng(2, 2, red));
  const right = decodePng(encodePng(2, 2, redWithOneBluePixel));
  assert.equal(diffPixels(left, right).differing, 1);
  assert.deepEqual(diffPixels(left, right).bbox, {
    x: 1,
    y: 0,
    width: 1,
    height: 1,
  });
});

test("a mask removes the dynamic region", () => {
  const result = diffPixels(left, right, {
    mask: { x: 1, y: 0, width: 1, height: 1 },
  });
  assert.equal(result.differing, 0);
  assert.equal(result.exact, true);
});

test("a size mismatch fails instead of comparing a prefix", () => {
  assert.throws(
    () =>
      diffPixels(
        decodePng(encodePng(2, 2, red)),
        decodePng(encodePng(3, 2, red)),
      ),
    /size/,
  );
});
```

Also test filter types 0–4 and an unsupported 16-bit PNG.

- [ ] **Step 2: Run them**

```bash
PATH="/usr/local/bin:$PATH" npx vitest run --project ui-evidence ui/blueprint/pixel.test.mjs
```

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement decode and diff**

Use `inflateSync` from `node:zlib` (PNG `IDAT` is a zlib stream, not a raw deflate stream); validate the PNG signature, IHDR and IDAT order, do not require CRCs for this bounded internal use, and bound the decoded buffer to `width * height * 4` before allocation. Reject interlaced images and color types other than 2/6.

- [ ] **Step 4: Implement the mask measurement**

`measureMask` navigates the live and rebuild URLs and evaluates:

```js
() => {
  const node = document.querySelector(".nav-github-count");
  if (!node) return null;
  const rect = node.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
};
```

Add a 2 px padding on every side. Record both rects in `evidence/pixel-diff.json`. If either is `null`, fail the criterion with `mask_not_measured`; do not fall back to a guessed rectangle (Review Focus 3). If no browser executable is available, skip only the measurement and keep O2 open with `why: "browser_unavailable"`; never compare without a measured mask.

- [ ] **Step 5: Wire the fidelity comparison**

In `scripts/blueprint-fidelity.mjs`, capture the rebuild with the same scenario (`1280×900`, DPR 1, `de-DE`, `Europe/Berlin`, 3,500 ms settle), write `surface/rebuild-screenshot.png`, then compare `surface/screenshot.png` and the rebuild screenshot. Write `evidence/pixel-diff.json` with width, height, differing, ratio, bbox, the mask, both measured rects, and the exact flag. Add the `web.visual.pixels` claim and ledger item.

- [ ] **Step 6: Remove O2 only on proof**

If `differing === 0` outside the mask, remove the O2 `openQuestion`. If not, keep O2 and include the bbox and ratio in `why`. The GitHub star counter is the only allowed mask; any other difference is a gap.

- [ ] **Step 7: Run the suite**

```bash
PATH="/usr/local/bin:$PATH" npm run test:blueprint-evidence
```

Expected: 0 failed. The O2 test asserts that an unmeasured mask keeps the gap and an exact masked diff removes it.

- [ ] **Step 8: Commit**

```bash
git add ui/blueprint/pixel.mjs ui/blueprint/pixel.test.mjs ui/blueprint/pixel-mask.mjs scripts/blueprint-fidelity.mjs ui/blueprint/criteria.mjs ui/blueprint.mjs
git commit -m "feat(blueprint): prove visual equality with a measured pixel diff"
```

---

### Task 8: Render every route, not 49 of 482

**Files:**

- Create: `scripts/blueprint-route-sweep.mjs`, `scripts/blueprint-route-sweep.test.mjs`
- Modify: `ui/blueprint.mjs` (`buildWeb` route-sweep input), `scripts/blueprint-fidelity.mjs`

**Interfaces:**

- CLI: `node scripts/blueprint-route-sweep.mjs --base <url> --routes <surface/site-routes.json> --out <evidence/route-sweep.json> --concurrency 4 --settle-ms 1500`
- Output: `{ base, started_at, finished_at, routes: [{ path, url, status, title, h1, dom_sha256, error }], summary: { total, ok, failed } }`

- [ ] **Step 1: Write the sweep test with a 3-route fixture**

Fixture server returns `/`, `/a`, `/b`; `/b` returns `500`. Assert `summary.total === 3`, `summary.ok === 2`, `summary.failed === 1`, and every route has a `dom_sha256` or an `error`.

- [ ] **Step 2: Run it**

```bash
PATH="/usr/local/bin:$PATH" npx vitest run --project ui-evidence scripts/blueprint-route-sweep.test.mjs
```

Expected: FAIL because the script does not exist.

- [ ] **Step 3: Implement the sweep**

Use `capture-browser-scenario` per route with the same browser executable and environment as the fidelity run. Bound concurrency to 4. Retry a failed navigation once, then record the failure. Never skip a route: a failed route is a named gap with status and error.

- [ ] **Step 4: Run the real sweep**

```bash
PATH="/usr/local/bin:$PATH" node scripts/blueprint-route-sweep.mjs \
  --base http://127.0.0.1:8901 \
  --routes surface/site-routes.json \
  --out evidence/route-sweep.json \
  --concurrency 4 --settle-ms 1500
```

Expected: 482 routes, 482 `ok`, 0 failed. Record the elapsed time; at 1.5 s settle this is expected to take roughly 12–20 minutes.

- [ ] **Step 5: Feed it into the package**

`buildWeb` already accepts `input.web.routeSweep`. Keep that interface; add the new script to `package.json` as `blueprint:route-sweep`. The package's route claims must cite `evidence/route-sweep.json` for every route, not only the 49 rendered before.

- [ ] **Step 6: Run the suite**

```bash
PATH="/usr/local/bin:$PATH" npm run test:blueprint-evidence
```

Expected: 0 failed.

- [ ] **Step 7: Commit**

```bash
git add scripts/blueprint-route-sweep.mjs scripts/blueprint-route-sweep.test.mjs ui/blueprint.mjs scripts/blueprint-fidelity.mjs package.json
git commit -m "feat(blueprint): render every captured route in the sweep"
```

---

### Task 9: Regenerate and prove the real package

**Files:**

- Modify: `artifacts/blueprints/rea-tools/README.md`, `BUILD-REPORT.json`, `REBUILD-REPORT.json`, `REBUILD-REPORT.md`, `REBUILD-FIDELITY.json`, `capture-scenario.json`, `rebuild-scenario.json`
- Regenerate: `artifacts/blueprints/rea-tools/rea-tools-blueprint.zip`, `dist/blueprint-1.0.0-corpus.zip` only if the shared generator changed

**Interfaces:**

- Consumes: Tasks 4–8
- Produces: the final ZIP and reports, with every number measured from that ZIP

- [ ] **Step 1: Rebuild the corpus archive twice**

```bash
PATH="/usr/local/bin:$PATH" npm run blueprint:build
sha256sum dist/blueprint-1.0.0-corpus.zip
PATH="/usr/local/bin:$PATH" npm run blueprint:build
sha256sum dist/blueprint-1.0.0-corpus.zip
```

Expected: the two digests are identical. If not, the generator has a clock/UUID/path leak; stop and fix it before building the real package.

- [ ] **Step 2: Re-capture the real target**

Use the existing `capture-scenario.json` (1280×900, DPR 1, `de-DE`, `Europe/Berlin`, 3,500 ms settle, all events, bodies and headers). Save the new evidence under `artifacts/blueprints/rea-tools/` only after the run; do not overwrite the old evidence until the new package reproduces.

- [ ] **Step 3: Add the real-target builder and build**

Create `scripts/blueprint-build-target.mjs` with this interface:

```text
node scripts/blueprint-build-target.mjs \
  --target https://rea.tools/ \
  --capture <evidence/web-capture.json> \
  --analysis <evidence/web-analysis.json> \
  --source-root <source/web/project> \
  --site-fetch <evidence/site-fetch.json> \
  --route-sweep <evidence/route-sweep.json> \
  --out artifacts/blueprints/rea-tools \
  --generated-at 2026-11-22T19:00:00.000Z
```

It calls:

```js
buildBlueprint({
  kind: "web",
  target: options.target,
  input: {
    web: {
      capture: options.capture,
      analysis: options.analysis,
      source: options.sourceRoot,
      site: join(options.sourceRoot, "_site"),
      siteFetch: options.siteFetch,
      routeSweep: options.routeSweep,
    },
  },
  includeSources: true,
  artifactsDir: options.out,
  reaVersion: "6.10.1",
  generatedAt: options.generatedAt,
  onProgress: () => {},
});
```

`generatedAt` is pinned so the ZIP is reproducible; the same value must be reused for both builds. Run the script twice and compare the ZIP SHA-256. Expected: identical.

- [ ] **Step 4: Materialize the rebuild from the ZIP alone**

```bash
rm -rf /tmp/rea-rebuild-final && mkdir -p /tmp/rea-rebuild-final
unzip -q artifacts/blueprints/rea-tools/rea-tools-blueprint.zip -d /tmp/rea-rebuild-final
python3 -m http.server 8901 \
  --directory /tmp/rea-rebuild-final/source/web/project/_site \
  >/tmp/rea-rebuild-server.log 2>&1 &
echo $! > /tmp/rea-rebuild-server.pid
curl -fsS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8901/
```

Expected: `200`. Start the server as a persistent process and keep the PID; a shell `&` inside a one-shot command may not survive the tool that started it. If the port is occupied, stop only the recorded PID from the previous run; do not kill by process name.

- [ ] **Step 5: Verify the unpacked package**

```bash
rm -rf /tmp/rea-final-check && mkdir -p /tmp/rea-final-check
unzip -q artifacts/blueprints/rea-tools/rea-tools-blueprint.zip -d /tmp/rea-final-check
(cd /tmp/rea-final-check && node audit/scripts/blueprint-verify.mjs .)
```

Expected:

```text
Dateien: <measured>
Referenzen: <n>/<n>
Gate: pass · ok=true · 0 Violations · Coverage 1
```

`Coverage 1` is permitted only when the ledger has 0 gaps and `open_questions` is empty. If any gap remains, the expected line stays `Coverage <1` and the gap is named in the report.

- [ ] **Step 6: Run the fidelity lane**

First run the same 482-route sweep against the served rebuild:

```bash
PATH="/usr/local/bin:$PATH" node scripts/blueprint-route-sweep.mjs \
  --base http://127.0.0.1:8901 \
  --routes /tmp/rea-rebuild-final/surface/site-routes.json \
  --out /tmp/rea-rebuild-final/evidence/rebuild-route-sweep.json \
  --concurrency 4 --settle-ms 1500
```

Then compare:

```bash
PATH="/usr/local/bin:$PATH" node scripts/blueprint-fidelity.mjs \
  --package artifacts/blueprints/rea-tools/rea-tools-blueprint.zip \
  --rebuild /tmp/rea-rebuild-final \
  --out artifacts/blueprints/rea-tools/REBUILD-FIDELITY.json \
  --scope /tmp/rea-rebuild-final/scope.json
```

`blueprint-fidelity` must read `evidence/rebuild-route-sweep.json` from the rebuild and report 482/482. If it does not yet consume that file, add the input in this task; do not leave the route criterion at 49/482.

Expected: 482/482 routes, 11/11 requests, 140+/140 criteria, 0 failed, pixel diff exact outside the measured mask, all seven worker checks recorded. Any failure is a reportable gap, not a skipped criterion. Stop the recorded server PID when the comparison is finished.

- [ ] **Step 7: Update the reports from this ZIP**

Every number in `README.md`, `BUILD-REPORT.json`, `REBUILD-REPORT.json`, and `REBUILD-REPORT.md` must be read back from the final ZIP and the final runs: byte size, SHA-256, file count, manifest count, source count, evidence count, claim counts, ledger covered/total, coverage, open points, test counts, fidelity counts. Do not copy numbers from the previous package.

- [ ] **Step 8: Run the required checks**

```bash
PATH="/usr/local/bin:$PATH" npm run test:blueprint-evidence
PATH="/usr/local/bin:$PATH" npm run blueprint:check
PATH="/usr/local/bin:$PATH" npm run check:fast
```

Expected: all exit 0. Report any check that could not run; do not call it passed.

- [ ] **Step 9: Commit**

```bash
git add artifacts/blueprints/rea-tools dist/blueprint-1.0.0-corpus.zip
git commit -m "feat(blueprint): ship the fully evidenced rea.tools package"
```

Do not push.

---

## Verification Boundaries

- **AI providers:** classification is proven against hermetic fixtures and, for `rea.tools`, against the absence of AI calls. A live OpenAI/Anthropic/Gemini call is **not** claimed unless a real target produced it. If the user supplies such a target, rerun Tasks 5 and 9 with it; the package must name the target and the captured request.
- **Worker:** the probe proves the live Cloudflare response, not a local `workerd` execution. A `workerd` run with the `ASSETS` binding is a separate check; if it is not run, say so.
- **Pixel:** the comparison proves equality at `1280×900`, DPR 1, `de-DE`, `Europe/Berlin`, for the captured page state. It does not prove equality at other viewports, locales, or interaction states.
- **Routes:** 482/482 DOM renders prove the captured route set, not unseen routes or authenticated states.
- **Upstream parity:** the merge proves upstream is an ancestor, not that every upstream behavior is exercised by this fork's tests. The upstream test suite result is reported separately.

## Self-Review

- **Spec coverage:** Task 2 covers the upstream runtime; Task 4 covers the capture facts; Task 5 covers business logic, external communication and AI/LLM; Task 6 covers O1; Task 7 covers O2; Task 8 removes the 49/482 limit; Task 9 binds the reports to the final ZIP. The mission's "real example" is `https://rea.tools/`; no task silently substitutes a fixture.
- **Step scan:** every test step names the test and its assertion; every code step names the file and signature; no step says "handle edge cases" or "add validation".
- **Type consistency:** `classifyService`, `serviceCalls`, `probeWorkerNegotiation`, `decodePng`, `diffPixels`, `measureMask`, and the sweep CLI are named identically in their interfaces and their wiring steps.
- **Review Focus:** each of the five lines has a named test in Task 4, 5, 6, or 7.
- **Proportion:** the plan names interfaces and test assertions, not full function bodies; the only code blocks are the tests and the live probe values that the implementer cannot derive.

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-11-22-upstream-parity-complete-blueprint.md`.

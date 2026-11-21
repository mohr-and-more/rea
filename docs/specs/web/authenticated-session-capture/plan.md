# Implementation plan

No implementation is included in this documentation change. The order below
keeps the security boundary reviewable before any session material can enter a
capture.

1. **Accept the decision.** Review
   [the ADR](../../../adr/web/authenticated-session-handoff.md) and record any
   change to the three scope decisions (SSO, IndexedDB/sessionStorage,
   screenshot policy) before implementation. Add the new spec to the
   [specification index](../../README.md).

2. **Define the handoff contract.** Add Studio-local types and validation for
   `SessionHandoff`: `source`, exact `target_origin`, bounded
   `allowed_origins`, `completion`, `login_timeout_ms`, `file_path`, `format`,
   fixed `screenshot: none`, fixed `redaction: session_values` and fixed
   `persistence: none`. Enforce that `target_origin` equals the scenario start
   URL's origin. Reject unknown fields and wildcard origins.

3. **Close the origin gap in the core.** `browserScenarioStorageSchema` describes
   allowed origins, but the scenario validation in
   `src/domain/browserScenario.ts` currently checks secret references and
   request paths, not every storage cookie destination or storage origin.
   Add explicit validation so a storage cookie destination and every
   localStorage/sessionStorage origin are within the selected exact origins.
   Keep session values as secret references only.

4. **Build the secret handoff.** Convert file cookies/localStorage values to
   per-run secret IDs. Pass values only to the capture child through an
   ephemeral channel. If the existing environment resolver is kept, construct a
   per-run child environment; never mutate the Studio process environment and
   never write `.env`. Drop the channel before returning results. Verify that
   `scenario.json` contains references only.

5. **Implement the storage-state reader.** Read the path on the Studio server,
   check owner, mode `0600`, regular file, no symlink and the 512 KiB limit,
   parse the strict Playwright subset, filter to the exact target, drop and count
   unrelated entries, reject domain/parent/IdP and expired cookie entries, and
   reject a file that carries sessionStorage, IndexedDB, CacheStorage or
   service-worker state. Enforce the cookie/localStorage limits in the spec.

6. **Implement headed login as a same-context capture.** Launch the existing
   Playwright browser through a new session orchestrator with a visible,
   disposable profile; navigate to the target; wait for explicit user
   confirmation; verify authentication; run the ordinary capture in the same
   context; close and delete the profile on every path. Do not export storage
   state. Preserve sessionStorage, IndexedDB, CacheStorage and service workers
   for this context, and allow service workers only in the disposable profile
   for approved origins.

7. **Extend authentication verification.** Reuse the final-URL/origin check and
   add same-origin login-path, OAuth-query, login-form and HTTP 401/403 checks.
   Treat ambiguous protected-page state as a failure. Do not capture a login
   page. For file import, return `session.auth.requires_headed_login` or
   `session.sso.requires_headed_login` so the repair is explicit.

8. **Enforce the screenshot policy.** Suppress screenshot capture for every
   authenticated run at the orchestrator and artifact layers, including
   pre-login or retry paths. Record `screenshot: withheld` as a limitation. Add
   a regression test that public runs still take screenshots.

9. **Add the Studio UI.** Add a protected-app flow with two source cards, the
   target-origin warning, an authorization acknowledgement, a headed-login
   confirmation/timeout and a path-only storage-state input. Never render or
   log values, never use an upload input for the session file, and never expose
   the handoff through MCP.

10. **Integrate with capture and the blueprint.** Add the session block and
    limitations to the capture result. Ensure evidence, DOM, headers, bodies,
    storage fingerprints and errors are redacted. Mark session-dependent
    acceptance criteria `requires: session`, skip them, and prevent `complete`.
    Make the rebuild prompt direct consumers to a local fixture or dedicated test
    account, not to production credentials.

11. **Test.** Implement the cases in the [specification test table](spec.md#test-cases)
    against local fixtures: SSO, IndexedDB, sessionStorage, screenshots, exact
    origins, file admission, auth walls, secret leakage, mutation, cleanup,
    concurrency, package content and acceptance. Include a real headed Chromium
    run with a local login fixture, not only a mocked browser.

12. **Security review and rollout.** Review the threat model and the hard
    boundaries, run the documentation and route checks, add a feature flag or
    explicit UI gate, and ship only after the public-capture regression suite is
    green. A proposed screenshot opt-in, SSO file format or encrypted session
    store is a separate decision, not a hidden extension of this plan.

No new dependency is required; Playwright and the existing scenario runtime are
already present. The work is a Studio/session-orchestration and validation
change, not a new capture engine.

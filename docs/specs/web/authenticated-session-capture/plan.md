# Implementation plan

No implementation is included in this documentation change. The order below
keeps the browser-ownership and security boundary reviewable before any session
material can enter a capture. Steps 5-7 are paired by source: file admission
happens before seeding and preflight, while headed admission starts only after a
successful preflight.

1. **Accept the decision.** Review
   [the ADR](../../../adr/web/authenticated-session-handoff.md) and record any
   change to the three scope decisions (SSO, IndexedDB/sessionStorage,
   screenshot policy) before implementation. Add the new spec to the
   [specification index](../../README.md).

2. **Define the Studio session contract.** Add Studio-local types and validation
   for `SessionHandoff`: `source`, exact `target_origin`, bounded
   `allowed_origins`, `completion`, `login_timeout_ms`, `file_path`, `format`,
   fixed `screenshot: none`, fixed `redaction: session_values` and fixed
   `persistence: none`. Canonicalize `target_origin` and every allowed origin;
   reject wildcards, parent hosts, userinfo, paths, queries, fragments,
   duplicates, more than 10 entries and an allowlist missing the target. The
   list is immutable. The HTTPS policy remains an open decision; do not add an
   HTTPS-only rule here. Add the session states from the
   spec and the routes `/api/web/session/{start,confirm,cancel,status}` plus
   `GET /api/csrf`. Enforce that `target_origin` equals the scenario start URL's
   origin. Reject unknown fields and every caller-supplied `cdp_endpoint`,
   `target_id`, `profile_path`, browser executable, cookie or storage-state
   object.

   The start response carries only an opaque `session_handle`, state and login
   timeout. The handle travels in `X-REA-Session` and is never put into a URL,
   log, scenario or package. `confirm` is a one-time POST that returns `202` and
   moves `awaiting_user` to `preflighting`; it must not synchronously capture.
   Replays and confirmations from any other state return
   `session.state.invalid` without starting a second preflight or capture.

3. **Add CSRF and origin binding before any state is touched.** Generate a
   per-process 256-bit token, expose it only through the same-origin
   `GET /api/csrf` with `Cache-Control: no-store`, and require `X-REA-CSRF` on
   the session start/confirm/cancel routes. Require matching exact `Host` and
   `Origin` headers for the served origin. `GET /api/csrf` and
   `/api/web/session/*` require a literal loopback bind and return `404`
   otherwise. Reject missing, `null`, opaque, cross-origin and rebinding values
   before reading the body, reject `Sec-Fetch-Site: cross-site`, accept no
   state-changing GET, and emit no CORS headers. Session mutations are POST-only.
   Keep `REA_UI_TOKEN`, when configured, as an independent check. Send
   `frame-ancestors 'none'` and `X-Frame-Options: DENY` on the Studio page; test
   that a cross-origin frame cannot start, confirm or cancel. Test that a
   cross-origin, tokenless or DNS-rebinding session request returns `403` and
   launches no browser or writes no artifact. Existing mutating Studio routes
   keep their current protections; do not add CSRF to them in this change.

4. **Build the Studio-owned browser and CDP lifecycle.** Add a session
   orchestrator that launches an owned Chromium with a private temporary profile
   and a local CDP endpoint, then connects to it and records the owned target
   ID. A headed session is visible; a file session may be headless. The
   orchestrator, not the capture command, owns the browser, profile, target and
   cleanup.

   Implement start, confirm, cancel and status against this owner. Confirm is
   accepted only in `awaiting_user`; cancel is accepted in every active state.
   Enforce `login_timeout_ms` and abort on timeout. Keep the CDP endpoint and
   target ID in Studio memory and pass them only to the capture stage; never
   return them to the UI, status endpoint, logs or package. The endpoint is not
   the normal user debugging port. Bind it locally with an unguessable browser
   ID. Whether web-content reachability requires a capability-gated transport is
   an open decision; do not add that transport as a v1 requirement. Check every
   top-level page, popup and redirect hop against the canonical allowlist before
   it continues; a violation fails the session and closes the browser. A handle
   is invalidated when cleanup completes. Do not expand this change to download,
   file-chooser or external-protocol denial; that behavior remains an open
   decision.

   `buildWebScenario` and `handleWebAnalyze` currently create
   `browser.mode: "launch"`; do not reuse that launch path for an authenticated
   session. The existing `capture-browser-scenario` command may remain the
   capture runtime, but it must not be the session owner.

5. **Implement strict storage-state parsing and filtering.** Open the path once
   with no-follow, verify owner, mode `0600`, regular-file type and the 512 KiB
   limit on the open descriptor, read bounded bytes from that same descriptor and
   never re-open the path. Parse the strict Playwright subset, filter to the exact
   target, drop and count unrelated entries, reject domain/parent/IdP,
   partitioned/unknown-scope, expired and malformed cookie entries, and reject a
   file that carries sessionStorage, IndexedDB, CacheStorage or service-worker
   state. Enforce the cookie and localStorage limits in the spec. Where the
   platform cannot provide the POSIX owner/mode check, fail closed with
   `session.file.permissions` and leave headed login available.

6. **Add the missing secret admission step.** Introduce an in-memory
   `SecretAdmission` that converts admitted values into generated
   `session_secret_*` references. It is separate from file validation and from
   `BrowserScenarioSecrets.resolve`.

   For a file, admit only the values that survived step 5 before seeding. For a
   headed session, run admission only after a successful preflight: inspect the
   owned target page's top-level origin with CDP and read target-effective
   cookies and top-level target-origin localStorage/sessionStorage. Include
   parent-domain cookies effective for the target, but no identity-provider-only
   or unrelated origins. Do not read other pages/iframes, IndexedDB,
   CacheStorage, service-worker bodies or history into the admission set. Names,
   domains, paths and keys remain local metadata; the package may carry only the
   existing redacted storage projection, never a raw value or a value-derived
   digest/fingerprint for an admitted value.

   Enforce the spec limits, including an 8 MiB total. Give each distinct value a
   random, value-independent, run-scoped `session_secret_*` reference of at
   least 128 bits. Outside the disposable browser profile, values live only in
   memory and in the one-run channel; the profile is the only permitted on-disk
   copy, while the user-supplied input file remains read-only and is not copied.
   They must not enter the Studio environment, `.env`, argv, another temporary or
   project file, `scenario.json`, status, logs, errors or the package. Pass the
   bounded reference-to-value map to the capture child over an inherited one-way
   pipe (or an equivalent in-process resolver); make every other descriptor
   close-on-exec and read the map once. The existing env-only
   resolver is not sufficient for this channel; extend the scenario secret
   declaration so an admitted reference does not need an `environment_variable`,
   and fail closed rather than falling back to environment variables, argv or
   disk. Redact raw, percent-encoded, JSON-string-escaped and HTML-escaped forms;
   for an admitted value, publish no value-derived digest, fingerprint, prefix,
   suffix or exact length. Drop the channel on every terminal path.

7. **Implement the required authentication preflight.** After `confirm` for a
   headed session, or after seeding for a file, run a read-only navigation and
   inspection in the Studio-owned context. Check every redirect hop and the
   main-document status; require the final URL's origin to equal
   `target_origin`; reject same-origin login/SSO paths, OAuth/SAML queries or
   fragments, identity-provider final pages, login walls and explicit 401/403
   responses. Check every top-level page/popup in the context. Do not treat a
   password field alone as a login wall. Perform no clicks, form submissions or
   capture actions. Store only `status`, `final_origin`,
   `redirect_hops_checked`, `allowlist_size`, check names and limitations in the
   session state, and expose that bounded result through `status`. Do not claim
   account or tenant identity.

   A failed preflight closes the browser, returns `session.auth.wall`,
   `session.auth.requires_headed_login` or `session.origin.not_allowed`, and
   never starts a headed admission or any capture. A successful headed
   preflight starts admission; a successful file preflight proceeds to connect.
   User confirmation is not verification.

8. **Make the capture stage connect, not launch.** Replace the authenticated
   capture path with a scenario using `browser.mode: "connect"`,
   `cdp_endpoint` and `target_id`. It must not include `executable_path`,
   `headless`, a new profile or a storage seed that would duplicate the Studio
   seeding. Start the capture stage only after preflight and admission. It
   attaches to the Studio-owned target, detaches when finished, and must not
   close or replace the Studio browser; add an explicit ownership/detach check
   even if the current connect implementation only disconnects. Set the
   observation scope to exactly `[target_origin]`; never pass the login
   allowlist to the capture process.

   Before writing any capture result or evidence, run the target-only filter:
   drop foreign-origin documents, requests, redirects, resources, workers,
   WebSockets, console locations, Web Storage and flow nodes; strip OAuth/SAML
   query and fragment values; remove cookie/auth/Referer headers, bodies, body
   shapes, source contents, source maps, console text and WebSocket payloads; and
   remove raw DOM and accessibility content, leaving only the structural
   projection from the specification or withholding those artifacts. A top-level
   capture navigation outside the target or to a login/OAuth boundary fails
   closed. If a private `scenario.json` is required by the runtime, write
   it in a private run directory with mode `0600`, keep it free of secret values
   and session seeds, and delete it after the run. Never put the CDP endpoint or
   target ID in evidence, the package or user-facing output. Public captures
   keep the existing launch-mode one-command path unchanged.

9. **Enforce the screenshot policy.** Suppress screenshot capture for every
   authenticated run at the orchestrator and artifact layers, including
   pre-login or retry paths. Record `screenshot: withheld` as a limitation. Add
   a regression test that public runs still take screenshots.

10. **Add the Studio UI.** Add a protected-app flow with two source cards, the
    target-origin warning, an authorization acknowledgement, a headed-login
    confirmation/timeout and a path-only storage-state input. Fetch the CSRF
    token from the same-origin endpoint, send it on the session calls through the
    shared API helper, and poll the status endpoint without putting the session
    handle in a URL. Do not add the CSRF token requirement to existing Studio
    routes. Never render or log values or the CDP endpoint, never use an upload
    input for the session file, and never expose the handoff through MCP.

11. **Integrate with capture and the blueprint.** Add the session facts and
    limitations to the capture result and `limits`, including the preflight
    result and admission scope; do not require typed marker tokens. The current
    contract has no `session` object, so add one only if the proposed extension
    is accepted; otherwise state the facts in `limits`. Ship no identity-provider
    origin or URL, login allowlist, OAuth/SAML material, secret reference or
    admitted value. The existing redacted storage projection may retain cookie
    and storage names, domains, paths and keys; admitted values stay
    `redacted-secret` with no fingerprint or exact length. The packaged scenario
    removes session seeds and references. Ship DOM/accessibility only as the
    structural projection from the specification, or withhold them. Add the
    optional `requires: "session"` field to acceptance checks, skip those checks
    with reason `requires:session`, and prevent `complete`. Make the rebuild
    prompt direct consumers to a local fixture or dedicated test account, not to
    production credentials.

12. **Test.** Implement the cases in the
    [specification test table](spec.md#test-cases) against local fixtures: SSO,
    IndexedDB, sessionStorage, screenshots, exact origins, file admission,
    auth walls, secret leakage, mutation, cleanup, concurrency, package content
    and acceptance. Add focused tests for the confirm endpoint (one shot,
    replay, wrong state), CSRF (missing, wrong, cross-origin, non-loopback
    bind), origin enforcement (canonical allowlist, IDN/trailing-dot/default-port
    forms, redirects, popups, capture scope), preflight (before confirm, login
    page, IdP page, OAuth/SAML query or fragment, 401/403, account settings),
    admission (headed cookies/localStorage/sessionStorage, bounds, no env or
    disk, random refs, close-on-exec pipe), cookie path mapping and unsupported
    platform owner checks, evidence filtering (IdP origin, OAuth parameter,
    header, body/source, package verifier, redacted storage metadata without
    admitted-value fingerprints, no admitted values), CDP connect (no launch,
    correct target, detach without closing, endpoint/target not disclosed),
    framing, and the optional `requires: "session"` skip. Reachability remains
    the open CDP transport decision. Include the open-once TOCTOU case.
    Include a real headed Chromium run with a local login fixture, not only a
    mocked browser, and a public-capture regression that still uses the
    launch-mode command.

13. **Security review and rollout.** Review the threat model and the hard
    boundaries, run the documentation and route checks, add a feature flag or
    explicit UI gate, and ship only after the public-capture regression suite is
    green. A proposed screenshot opt-in, SSO file format or encrypted session
    store is a separate decision, not a hidden extension of this plan.

No new dependency is required; Playwright, the existing capture runtime and the
existing local Studio server are already present. The work is a session
orchestration, CSRF, admission and validation change, not a new capture engine.

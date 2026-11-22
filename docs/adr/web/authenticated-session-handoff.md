# Authenticated captures use an isolated, one-run session handoff

**Status:** Proposed (2026-11-21). This record decides the design; it does not
include or approve an implementation.

## Context

REA Studio can produce a web blueprint from a public page. It cannot currently
capture an application that requires a signed-in browser session: the Studio
scenario builder in `ui/server.mjs` always sets `headless: true` and supplies
neither `storage` nor `secrets`, and `ui/index.html` says that login-protected
areas are unsupported.

The scenario contract already supports more than the Studio exposes.
`src/domain/browserScenarioValues.ts` accepts cookies, localStorage and
sessionStorage seeds. `PlaywrightScenarioSession.ts` installs cookies and
`PlaywrightScenarioStorage.ts` seeds values before page scripts run.
`PlaywrightScenarioBrowser.ts` supports a visible browser and owns a temporary
profile. `BrowserScenarioSecrets.ts` resolves values from environment references
and redacts them from captures; screenshots are withheld when secrets are
declared. Storage is captured only as metadata; non-declared values keep
fingerprints, while declared values use `redacted-secret`.

Two existing facts force the design rather than merely constrain it:

- A scenario cookie is installed from a `destination` URL, not from a
  Domain/Path/expiry tuple. Parent-domain and SSO cookies are not losslessly
  representable through that field.
- Playwright storage state contains cookies and localStorage. It does not
  contain sessionStorage, IndexedDB, CacheStorage or service-worker
  registrations. The core can seed sessionStorage for other producers, but that
  does not make a Playwright storage-state file complete.

The security question is therefore not whether REA can inject a cookie. It is
which state may enter a capture, where that state lives, who can observe it, and
what may leave the run.

## Scope decisions

These decisions were made first because they determine the mechanism. They are
not open questions in this ADR.

### SSO

**Decision:** SSO is supported only through the isolated headed login window.
Storage-state import is restricted to exact-origin, host-only cookies and
target-origin localStorage; it must reject parent-domain and identity-provider
entries rather than approximate them, while admitting any remaining target
state.

The user authenticates in the dedicated browser window. REA never fills an SSO
form, drives an identity provider, or asks for a password. The login window may
visit explicitly approved identity-provider origins, but those origins are
never seeded from a file and their cookies never enter the blueprint package.
If a storage-state run still reaches a login page, the run fails with
`session.sso.requires_headed_login`; it does not retry with a partially imported
session.

### IndexedDB, sessionStorage and service workers

**Decision:** Headed login preserves the complete browser context, including
sessionStorage, IndexedDB, CacheStorage and service-worker state, because the
capture runs in the same context in which the user signed in. Storage-state
import supports cookies and localStorage only.

In v1, a storage-state file never carries sessionStorage, IndexedDB, CacheStorage
or service-worker registrations. The Studio does not expose a REA-specific
session file to work around that limit. If an app depends on one of those stores,
the user must use headed login; a file run that remains on a login page fails
closed with `session.auth.requires_headed_login`. Service workers, when an app
needs them, are allowed only in the disposable headed profile, only for the
approved origins, and are deleted with the profile.

The core's existing sessionStorage seeding remains available to other scenario
producers. It is intentionally outside this Studio handoff contract.

### Screenshot policy

**Decision:** An authenticated run produces no screenshot. There is no override
in v1, for either headed login or storage-state import.

Screenshots cannot be reliably redacted: account data, names, document contents,
avatars and one-time codes can all appear in pixels. The core already withholds
screenshots when a scenario declares secrets, but headed login does not know the
session values up front. A blanket prohibition removes the ambiguity. The
package records `screenshot: withheld` as a limitation and never claims visual
evidence for the protected surface. Public, session-free captures keep their
existing screenshot behavior.

A future opt-in would need its own decision record, a synthetic account or
fixture, and an explicit redaction story. It is not part of v1.

## Decision

1. **Two session sources, one default.** The supported handoff is a visible,
   isolated login window owned by Studio. Studio launches the browser, holds a
   local CDP endpoint and target, and the capture stage attaches to that same
   browser; it does not launch a replacement or attach to an arbitrary endpoint.
   The endpoint is local-only and undisclosed. Whether web-content reachability
   requires a capability-gated transport remains an open decision.
   A local Playwright storage-state file is the second source, limited to
   exact-origin, non-SSO apps that do not need sessionStorage, IndexedDB,
   CacheStorage or service workers. The normal browser profile, arbitrary CDP
   attachment, raw `Cookie` header paste and a persistent REA profile are not
   session sources.
2. **One run, no persistence.** Session material exists only for the run. The
   browser uses an owned temporary profile with owner-only permissions; that
   profile is the only permitted on-disk copy. The user-supplied storage-state
   file, when present, remains the user's read-only input and is never copied.
   The profile, child processes, secret channel and session handle are destroyed
   after success, failure or cancellation. No session value is written to the
   scenario file, `.env`, logs, evidence, the package or any other file outside
   that profile.
3. **Exact origin authority.** The handoff names a `target_origin` that must
   equal the scenario start URL's origin. Allowed origins are a canonical,
   explicit, bounded list of exact `scheme://host:port` values with no wildcards.
   Every top-level page, popup and redirect hop is checked. Whether non-loopback
   origins require HTTPS remains an open decision. Credentials are installed
   only for admitted values; every other cookie or origin in a storage-state
   file is dropped and counted, never installed. For headed login, the allowlist covers the target and
   identity-provider origins used to sign in; capture and evidence remain on the
   target origin.
4. **The scenario file carries references, not secrets.** Converted cookie and
   Web Storage values undergo explicit admission and become secret references.
   Outside the disposable browser profile, admission values are held only in
   memory and passed to the capture stage over a single-use inherited channel (or
   an equivalent in-process resolver); the profile is the only permitted on-disk
   copy. They must not enter an environment variable, argv, another temporary or
   project file, log, status, evidence, package or `.env`; the existing env-only
   resolver is not the admission channel. The channel is destroyed after one run
   and never logged.
5. **Authentication is verified before capture.** After the one-time headed
   confirmation, or after file seeding, a read-only preflight checks the final
   origin and redirect chain. The final URL must be on the target origin, not a
   login or OAuth path, and the page must not be a login wall. The existing
   cross-origin-only auth-wall detection is extended to same-origin login pages
   and explicit HTTP authentication failures. An unverifiable session fails
   closed rather than capturing the login screen.
6. **The package is session-free.** It may record the source kind, target
   origin, verification result, the existing redacted storage projection (names,
   domains, paths and keys) and limitations. It never records cookies, storage
   values, value-derived fingerprints or digests for admitted values, account
   identity, identity-provider origins or URLs, OAuth/SAML material, the login
   allowlist or a session handle. Evidence is target-origin-only and body/source
   text is withheld. Acceptance checks that need the session are
   `requires: "session"`, are skipped with reason `requires:session`, and cannot
   make the package `complete`.
7. **Authenticated acceptance uses a fixture or test account.** A production
   session is not a reproducible acceptance dependency. Rebuild and acceptance
   guidance uses a local test fixture or a dedicated test account supplied
   outside the package; the package states that boundary explicitly.

## Consequences

- REA can observe authenticated surfaces, including SSO and IndexedDB-backed
  sessions, without reading the user's everyday browser profile or exporting
  tokens from it.
- Headed login requires a graphical local session and a human. Headless or
  unattended runs cannot use it. Storage-state import remains available only
  where its narrower state model is sufficient.
- Authenticated packages will often be `partial`: the screenshot is withheld,
  storage evidence is limited to the existing redacted projection with admitted
  values withheld, and acceptance checks that require a session are skipped.
  That is the intended proof ceiling, not a bug to hide.
- The Studio needs a new session orchestrator, a confirmation endpoint, CSRF
  and origin protection, and a UI flow. The capture engine needs strict origin
  validation for storage, a same-origin auth-wall check, and a capture-connect
  path that attaches to the Studio-owned browser without launching or closing
  it. Admission must use the one-run channel rather than the env-only resolver.
- Apps that rely on SSO, sessionStorage, IndexedDB, CacheStorage or service
  workers are explicitly headed-only. A storage-state import cannot be
  presented as equivalent.
- The design still trusts the target application with the session it is given.
  A malicious or compromised target can read its own origin's storage and
  exfiltrate it. Only authorized targets should be captured.
- Same-user malware, a compromised host or root can read process memory and
  local files. The one-run, disposable-profile design reduces exposure; it
  cannot defend against a compromised operating system.

## Related documents

- [Feature specification](../../specs/web/authenticated-session-capture/spec.md)
- [Implementation plan](../../specs/web/authenticated-session-capture/plan.md)
- [Tasks](../../specs/web/authenticated-session-capture/tasks.md)

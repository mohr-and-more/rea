# Authenticated browser session handoff for web blueprints

**Status:** Proposed (2026-11-21). This specification records a design; it does
not implement it.

**Decision record:** [Authenticated captures use an isolated, one-run session handoff](../../../adr/web/authenticated-session-handoff.md)
**Plan:** [plan.md](plan.md)
**Tasks:** [tasks.md](tasks.md)

## Problem

REA can capture a public website, but Studio cannot capture an application that
requires a signed-in browser session. The scenario builder in `ui/server.mjs`
sets `headless: true` and supplies no `storage` or `secrets`. The UI correctly
says that login-protected areas are unsupported. A user who wants a blueprint of
a protected application has to abandon the capture or hand over credentials in a
way REA does not govern.

The underlying scenario contract already accepts cookies, localStorage and
sessionStorage seeds, and it can launch a visible browser with a temporary
profile. The missing piece is a safe Studio handoff: a named source, exact
origin authority, secret handling, authentication verification, cleanup, and a
blueprint that states what the session did and did not prove.

### Why the existing one-command capture path is not enough

`handleWebAnalyze` builds a headless `browser.mode: "launch"` scenario and runs
`capture-browser-scenario` as one command. That command starts and owns its own
browser. It therefore has no Studio-held browser in which a user can sign in, no
live context that can wait for a confirmation, and no session to hand to a
preflight or to a separate capture stage. Calling the command again would start
a second browser, not continue the authenticated one.

Headed login is consequently an orchestration feature, not a flag on the
existing command. Studio must own the visible browser and its local CDP
endpoint, expose a confirmation endpoint, verify the session, admit its values,
and only then run the capture stage in `browser.mode: "connect"` against that
same browser. The existing one-command path remains suitable for public
captures, but it is not the session mechanism for an authenticated run.

## Requested boundaries

This design keeps four boundaries. They are the requirements that come from the
request and the existing session contract; other policies below are described as
open decisions where they are not established yet.

1. **Local, Studio-owned session.** Studio owns the visible browser and its
   session API. The handoff is local-only, is not exposed through MCP or a
   remote service, and does not import the normal browser profile or attach to a
   user-supplied CDP endpoint, target or profile.
2. **Exact target origin.** `target_origin` equals the scenario start URL's
   origin. Login navigation uses a canonical, bounded allowlist; capture and
   evidence remain on `target_origin`.
3. **One run, no persistence.** Session state lasts one run, uses a disposable
   profile, and is destroyed on every terminal path. There is no resume or
   durable session store.
4. **No session values in produced artifacts.** Admitted values become
   run-scoped references. Values do not enter the local scenario, evidence,
   logs, status or package; the package states the admission scope.

## Scope decisions

These product decisions are resolved before the mechanism. They are not open
questions.

### SSO

**Decision:** SSO is supported only through the isolated headed login window.
Storage-state import admits exact-origin, host-only target cookies and
target-origin localStorage. It never imports identity-provider cookies or
parent-domain cookies.

Why: SSO depends on cookies on an identity-provider origin and often on a
parent-domain cookie. The scenario cookie contract uses a `destination` URL and
cannot preserve Domain/Path semantics without loss. Approximating an SSO session
from a partial file would produce a capture that looks authenticated while
silently missing the state that made it work.

Consequences:

- The user signs in personally in the dedicated browser window; REA does not
  fill the form, submit credentials or automate MFA.
- The login window may visit approved identity-provider origins, but capture
  and evidence remain on the target origin. The login allowlist is not passed to
  the capture stage and is not an observation scope.
- A storage-state run that reaches a login page fails with
  `session.sso.requires_headed_login`; it does not fall back to a partial
  session.
- The package never contains identity-provider cookies, origins, URLs,
  OAuth/SAML material or account identity.

### IndexedDB, sessionStorage and service workers

**Decision:** Headed login preserves the complete browser context, including
sessionStorage, IndexedDB, CacheStorage and service-worker registrations,
because the capture stage attaches by CDP to the Studio-owned browser
in which the user signed in; it never starts a second browser. The storage-state
file supports cookies and localStorage only.

V1 does not add sessionStorage, IndexedDB, CacheStorage or service-worker
seeding to the Studio file contract. If the application depends on one of those
stores, the user must use headed login. A file run that remains on a login page
fails with `session.auth.requires_headed_login`; it is not reported as a
successful authenticated capture.

The core's sessionStorage seed remains available to other scenario producers.
It is intentionally not exposed by this handoff. Service workers, when needed,
are allowed only in the disposable headed profile, only for approved origins,
and disappear with that profile.

### Screenshot policy

**Decision:** An authenticated run produces no screenshot, for either source.
There is no override in v1.

Screenshots cannot be reliably redacted. Account names, document contents,
avatars, one-time codes and other personal data appear in pixels. The existing
capture already withholds screenshots when secrets are declared, but headed login
does not know the values before the user signs in. A blanket prohibition removes
that ambiguity. The current package has no screenshot field; the implementation
must state in `limits` that no screenshot was produced. If the proposed session
extension is
implemented, `session.screenshot` is `withheld`. In either case the package
never claims visual evidence for the protected surface.

Public, session-free captures keep the existing screenshot behavior. An opt-in
for protected screenshots requires a separate decision record and a synthetic
account or fixture; it is not a future flag hidden in this feature.

### DOM and accessibility policy

**Decision:** An authenticated blueprint MUST NOT contain account-scoped DOM or
accessibility content. The only permitted DOM or accessibility evidence is a
non-content structural projection; if that cannot be produced, the DOM and
accessibility artifacts are withheld. There is no override in v1.

Account data is not enumerable. Names, e-mail addresses, document titles,
messages, avatars and identifiers are not session secrets, so value-based
redaction cannot find them. Classifying text by pattern is unreliable, and REA
redacts explicitly marked values rather than guessing which text is personal.
Withholding content is therefore the only rule that does not depend on
classification.

Raw DOM and accessibility content may exist only in the disposable browser and
in run memory. It MUST NOT be written to the capture result, evidence, logs or
the package.

The structural projection may contain only element names, hierarchy, sibling
order, aggregate counts, landmark roles, heading levels, control kinds, form
methods and attributes from a fixed vocabulary (`role`, `type`, `method`,
`lang`). It MUST NOT contain text nodes, accessible names, labels, placeholders,
`alt`, `title`, `aria-*` string values, form values, `href`/`src`/`action`
values, raw `id`/`class`/`name`/`data-*` values, inline styles, or selectors
derived from content. Where a structural selector is needed, it is positional
(`main form:nth-of-type(1) button:nth-of-type(2)`); if the capture cannot
produce one, the DOM is withheld.

The current package has no DOM or accessibility status field. The implementation
must report the result only in `limits`: either the DOM and accessibility
evidence is structural-only or it is withheld. The proposed
session extension, not the current contract, adds `session.dom` and
`session.accessibility` with those values. The handoff's fixed `screenshot: none`
is likewise a descriptive limit today and `session.screenshot: withheld` only
after that extension; `dom` and `accessibility` are package outputs, not handoff
inputs. A structural projection is not a claim of complete DOM evidence;
structural shape and element counts can still reveal application state or
volume.

Public, session-free captures keep their existing DOM, accessibility and
screenshot behavior. A future opt-in for account-scoped DOM or accessibility
content requires a separate decision record and a synthetic fixture; it is not a
flag in this feature.

### Identity-provider and OAuth evidence

**Decision:** Authenticated evidence is target-origin-only. Identity-provider
documents, requests, redirects, cookies, storage, console output and WebSocket
payloads are never retained or packaged, and OAuth/SAML protocol material is
removed even when it appears on a target-origin URL.

The login window needs the allowlist to reach the identity provider. The capture
stage does not: it receives only `target_origin` as its observation scope. Any
top-level capture navigation to another origin fails closed. Foreign-origin
subresources are excluded and counted, never retained with redacted fields. This
prevents the package from disclosing the identity provider, tenant, callback URL,
authorization code, state/nonce, token or assertion.

The filter is structural, not a guess about which strings are secret. It applies
an exact-origin rule, an explicit OAuth/SAML parameter set, and a post-capture
package verifier. It is necessary because admitted session values do not include
authorization codes, OAuth state or identity-provider cookies. See
[Identity-provider and OAuth evidence boundary](#identity-provider-and-oauth-evidence-boundary).

## Outcome

A local user can select **Geschützte App aufnehmen**, choose a headed login or a
local storage-state file, confirm the headed login through Studio's confirmation
endpoint, pass the authentication preflight, and capture the authenticated
application in the same Studio-owned session. The resulting blueprint contains
redacted observations, a structural surface projection where one can be
produced, and explicit session limits. It contains no cookie, token, storage
value, storage-state file, session handle, identity-provider origin or URL,
OAuth/SAML material or account-scoped DOM/accessibility content, and it does not
claim a screenshot it did not produce.

## User flows

### Headed login

1. The user enters the target URL, selects **Im Browser anmelden**, reviews the
   exact target origin and every allowed origin, and confirms that they are
   authorized to capture the target and to visit those login origins. The UI
   warns that preflight verifies the application, not the account or tenant.
   Studio obtains a CSRF token for the local session API before it starts
   anything.
2. The user starts the Studio-owned session. Studio validates the handoff,
   launches Chromium with a new temporary profile, visible, with no extensions,
   sync, password manager or user profile, and obtains a local CDP endpoint for
   the selected target. The session enters `awaiting_user`; no capture has
   started.
3. The user signs in, including SSO or MFA if the application requires it.
4. The user selects **Anmeldung abgeschlossen**. The UI sends a CSRF-protected
   request to Studio's confirmation endpoint. A timeout or **Abbrechen**
   closes the browser and discards the session. Confirmation records the user's
   assertion; it is not proof that authentication succeeded.
5. Studio transitions to `preflighting` and verifies the final origin and login state in the same owned browser. It does not capture a login page, an
   identity-provider page or HTTP 401/403 response. The entire redirect chain,
   including query and fragment parameters, is checked; a final-URL-only check is
   insufficient.
6. Only after a successful preflight does Studio perform secret admission for
   the headed session. Outside the disposable browser profile, it keeps the
   admitted values in memory, assigns secret references and never exports
   storage state. The profile is the only permitted on-disk copy.
7. Studio starts the capture stage with `browser.mode: "connect"`, the
   Studio-issued local CDP endpoint and the owned target ID. The capture
   stage does not launch or own a browser, does not use the launch-mode
   one-command path, and does not copy the session into a new context. The
   same context retains sessionStorage, IndexedDB, CacheStorage and service
   workers.
8. Studio closes the context, removes the profile, drops the secret channel and
   invalidates the handle. The session is never exported, and no screenshot is
   taken.

REA must not capture before the user confirms and the authentication preflight
passes. If the final page is still a login page or an identity-provider page,
the run fails closed.

### Storage-state file

1. The user selects **Storage-State-Datei** and enters the absolute path of a
   local Playwright storage-state file. The file is read directly by the local
   Studio server; it is not uploaded through the browser and its contents are
   never rendered in the page.
2. Studio validates ownership, permissions, size and shape, and filters the file
   to the exact target origin. Unrelated cookies and origins are dropped and
   counted, never installed.
3. Studio performs secret admission for the filtered values, turns each into a
   secret reference, and keeps the values only in memory and the one-run channel
   outside the disposable browser profile. The scenario file stores references,
   never values; the profile is the only permitted on-disk copy, while the
   user-supplied file remains the read-only input.
4. Studio launches an owned temporary browser, seeds the admitted state and
   performs the read-only authentication preflight. If the target needs SSO,
   sessionStorage, IndexedDB, CacheStorage or service workers, the run fails
   with a headed-login repair.
5. Capture connects to the same Studio-owned browser by its local CDP endpoint
   and runs headless with no screenshot. It does not start a second browser. The
   profile
   and secret channel are destroyed afterward.

## Session handoff contract

The Studio API accepts one handoff object alongside the existing web capture
request. It is a local-only contract; it is not exposed through MCP or a remote
service.

### Studio ownership and API

For every authenticated source, Studio owns the browser that contains the
session. The capture stage is a consumer of that browser, never its owner. In
particular, a headed login is a Studio-owned session: the browser stays alive
while the user signs in, the confirmation endpoint advances the session only
after a user action, and the capture stage attaches to the same local CDP
endpoint and target that Studio created. The existing `capture-browser-scenario`
launch path cannot provide this lifecycle.

| Method | Route                      | CSRF | Purpose                                                                                                                                |
| ------ | -------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/csrf`                | no   | Read-only, same-origin token bootstrap for the local Studio page.                                                                      |
| `POST` | `/api/web/session/start`   | yes  | Validate the handoff and start the Studio-owned browser. Returns the opaque handle and state, never the CDP endpoint.                  |
| `GET`  | `/api/web/session/status`  | no   | Read-only state, preflight result, capture progress and limitations. The handle travels in `X-REA-Session`, not a URL or query string. |
| `POST` | `/api/web/session/confirm` | yes  | One-time confirmation from `awaiting_user`; starts the preflight. The body carries no credentials, final URL or storage values.        |
| `POST` | `/api/web/session/cancel`  | yes  | Aborts the session and cleans up. It is accepted from any active state and never starts a capture.                                     |

`GET /api/csrf` is not part of the session API. It remains available on the
configured Studio bind, including a non-loopback bind, so the existing protected
Studio routes can obtain their CSRF token. All `/api/web/session/*` routes are
loopback-only: on any other bind they return `404` and do not start, confirm or
cancel a session. The CSRF token endpoint never enables or exposes a session
route.

The start request carries the handoff object and the existing capture request.
It returns `{ "session_handle", "state", "login_timeout_ms" }`; the CDP
endpoint and target ID stay inside Studio. The handle is a 256-bit random,
one-run capability that must never be serialized into a scenario or package,
logged or put in a URL. The status endpoint exposes only bounded state and
error codes.

Confirmation is asynchronous because preflight and capture can outlive one HTTP
request. `confirm` returns `202` after the one-way transition to `preflighting`;
the UI follows `status` until `capturing`, `failed` or `closed`. A second
confirmation, a confirmation from any other state, or a confirmation after
cleanup is rejected with `session.state.invalid`; it never starts a second
preflight or capture. The endpoint does not accept a user-supplied
`cdp_endpoint`, `target_id`, `profile_path`, cookie, storage state or browser
executable. Those fields are unknown input and are rejected.

### CSRF and origin binding

The session API is not protected by the fact that it listens on loopback. A
malicious web page can still send a cross-origin request to a loopback port, and
a state-changing GET or an unguarded POST could start a browser, confirm a
session or cancel a run. The guard is not limited to the new routes: every
mutating Studio endpoint used by the page, including `/api/web/analyze`,
`/api/blueprint/build`, `/api/upload`, `/api/run`, `/api/mcp/action` and the
session `start`/`confirm`/`cancel` routes, requires all of the following:

- No state changes on `GET` or `HEAD`; session mutations are `POST` only.
  Existing non-GET routes keep their method and receive the same guard.
- A `Host` header and an `Origin` header that name the Studio page's exact
  served origin at the bound port. For the session API that origin must be a
  literal loopback (`127.0.0.1:<port>` / `http://127.0.0.1:<port>` or
  `localhost:<port>` / `http://localhost:<port>`); other Studio routes use the
  configured bind. Missing, `null`, mismatched, opaque or rebinding values are
  rejected before the body is parsed or state is looked up.
- A per-process 256-bit CSRF token, generated from a cryptographically secure
  random source, delivered only to the same-origin Studio page by `GET /api/csrf`
  with `Cache-Control: no-store`, and sent back in the `X-REA-CSRF` header. The
  token is compared in constant time; it is not accepted in a query string, form
  field or cookie.
- The opaque session handle in `X-REA-Session` for session routes. The handle
  alone is not enough for a session mutation, and the CSRF token alone is not
  enough for another session.
- A fetch metadata check that rejects `Sec-Fetch-Site: cross-site` (and any
  cross-site value) as defence in depth, not as the primary control.
- No CORS opt-in: the API does not emit `Access-Control-Allow-Origin` or allow
  credentials. Cross-origin reads stay unreadable even if a request is sent.

A failed check returns `403` without revealing whether a handle exists, and
makes no state change. Session routes report `session.csrf.invalid`; existing
Studio routes keep their current protections and do not use this session CSRF
guard. If Studio is bound to anything other than a literal loopback address,
`/api/csrf` and `/api/web/session/*` are unavailable (404); the capture API must
not expose a headed login over a network interface. `GET /api/csrf` uses the
configured served origin for `Host`/`Origin`, and stays same-origin, non-CORS
and `no-store`; it does not make the session API reachable. The CSRF token does
not replace `REA_UI_TOKEN` when that token is configured; both checks apply
independently. The Studio page response MUST send
`Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`;
the protected-app flow MUST not be embeddable in another page, and the
confirmation control requires an explicit user gesture. A framed Studio page
cannot be used to start or confirm a session.

### Common fields

| Field             | Type   | Rule                                                                                                                                                                                                                                                                                                                                               |
| ----------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`          | enum   | `headed_login` or `storage_state_file`.                                                                                                                                                                                                                                                                                                            |
| `target_origin`   | string | Canonical exact `scheme://host[:port]`; no path, query, fragment or userinfo. Must equal the scenario start URL's origin. The start URL must not be a login or OAuth/SAML URL.                                                                                                                                                                     |
| `allowed_origins` | array  | Canonical exact origins only; includes `target_origin`; at most 10; no wildcards, parent domains, userinfo, paths, queries, fragments or duplicates. Headed login may add identity-provider origins used to sign in; capture and evidence remain on `target_origin`. For a file, exactly `[target_origin]`. The list is immutable for the session. |
| `screenshot`      | string | Fixed `none`. A caller cannot request a screenshot for an authenticated run.                                                                                                                                                                                                                                                                       |
| `redaction`       | string | Fixed `session_values`. Every admitted session value is treated as a declared secret.                                                                                                                                                                                                                                                              |
| `persistence`     | string | Fixed `none`. The session is valid for one run and is never resumed or stored.                                                                                                                                                                                                                                                                     |

### Origin allowlist enforcement

`target_origin` and every `allowed_origins` entry are canonicalized with the URL
parser and stored in canonical form. Validation rejects an entry with a scheme
other than `http` or `https`, a wildcard, a parent-domain or suffix form,
userinfo, a path, query, fragment, percent-encoded host, trailing dot, a
non-ASCII host that is not already punycode, or a duplicate canonical origin.
`target_origin` must be present in the list. The list is limited to 10 entries
and is fixed for the session; there is no endpoint to add an origin after
`start`. Whether a non-loopback `http` origin should be rejected is an open
decision, not a requirement here.

The allowlist governs **top-level login navigation only**. It is not a network
sandbox for subresources, and it is not the capture scope. The browser's ordinary
cookie Domain/Path and SameSite rules remain in force; REA never copies a target
cookie to an allowed origin.

Enforcement points:

1. `start` validates the list before a browser is launched. Invalid entries fail
   with `session.origin.mismatch` and start no browser.
2. Every top-level page or popup in the Studio-owned context must start at
   `about:blank` or an allowed origin. Every top-level navigation and every
   redirect hop is checked against the canonical list before the navigation is
   allowed to continue. A non-HTTP(S) navigation, a disallowed origin or a
   redirect to one fails the session with `session.origin.not_allowed`, stops
   loading and closes the browser. A final-URL-only check is insufficient.
3. `confirm` and the preflight re-check the complete redirect chain and the final
   URL. The final URL must be on `target_origin`, not merely inside the
   allowlist. A login flow that ends on an identity-provider origin fails with
   `session.auth.wall`.
4. The capture stage is started with an observation scope of exactly
   `[target_origin]`; it never receives the login allowlist. A capture-time
   top-level navigation to another origin fails with `session.origin.not_allowed`.
   A same-origin login path, OAuth callback query or OAuth fragment fails with
   `session.auth.wall`.
5. The post-capture evidence filter and package verifier enforce the same
   target-origin rule on every URL-bearing artifact. A foreign origin that
   cannot be removed without losing required evidence fails the run with
   `session.evidence.unsafe`.

### Source-specific fields

| Field              | Source               | Rule                                                                                                  |
| ------------------ | -------------------- | ----------------------------------------------------------------------------------------------------- |
| `completion`       | `headed_login`       | Fixed `user_confirmed`; capture starts only after the user selects the confirmation.                  |
| `login_timeout_ms` | `headed_login`       | Default 300,000; minimum 1,000; maximum 900,000. Timeout aborts and cleans up.                        |
| `format`           | `storage_state_file` | Fixed `playwright-storage-state-v1`.                                                                  |
| `file_path`        | `storage_state_file` | Absolute path to a regular file, owned by the current user, mode `0600`, no symlink, at most 512 KiB. |

### Examples

Headed login:

```json
{
  "source": "headed_login",
  "target_origin": "https://app.example.test",
  "allowed_origins": ["https://app.example.test", "https://idp.example.test"],
  "completion": "user_confirmed",
  "login_timeout_ms": 300000,
  "screenshot": "none",
  "redaction": "session_values",
  "persistence": "none"
}
```

Storage-state file:

```json
{
  "source": "storage_state_file",
  "target_origin": "https://app.example.test",
  "allowed_origins": ["https://app.example.test"],
  "format": "playwright-storage-state-v1",
  "file_path": "/home/user/rea-session.json",
  "screenshot": "none",
  "redaction": "session_values",
  "persistence": "none"
}
```

These examples contain no credential values.

### Outputs

The handoff returns only:

- an opaque, one-run `session_handle` that cannot be serialized into a scenario
  or package;
- a bounded authentication-preflight result with `status`, `final_origin`, the
  checks performed and the limitations;
- the ordinary capture result, with session limits and a structural surface
  projection or a statement that it was withheld, and no session material.

The status endpoint exposes the same state and preflight result without session
material. It never returns cookies, storage values, the storage-state file, a browser
profile path, a CDP endpoint, a target ID, the login allowlist, an
identity-provider origin or an account identity.

### Lifecycle

```text
headed: created -> validating -> launching -> awaiting_user -> preflighting -> admitting -> connecting -> capturing -> closed
file:   created -> validating -> admitting -> seeding -> preflighting -> connecting -> capturing -> closed
```

`validating` checks the canonical target origin, every canonical allowed origin,
source-specific fields and file admission, including the single open of the
storage-state file. For a headed login, `awaiting_user` is entered only after
Studio owns a visible browser; every top-level login navigation is checked
against the allowlist. `confirm` is the only event that may move it to
`preflighting`. For a file, values are admitted before seeding so the preflight
can run with the session installed. A headed session performs admission only
after the preflight succeeds. The capture stage is fixed to `target_origin` as
its observation scope.

`preflighting` is a read-only check in the same browser; it is not a capture.
`connecting` starts the capture stage against the Studio-issued local CDP
endpoint and target ID; the capture stage must not launch a browser. `capturing`
begins only after that attachment is established. Every active state can move
to `failed`; cancellation is accepted while awaiting the user, during preflight
or during capture. Every terminal path closes the browser, removes the
temporary profile, drops the secret channel and invalidates the handle. A handle
is never reused across runs.

### File parsing and admission

The file is opened once with no-follow semantics. Studio verifies on the open
descriptor that it is a regular file, owned by the current user, mode `0600`, not
a symlink and at most 512 KiB, then reads at most 512 KiB from that same
descriptor. It never re-opens the path. A path that cannot be opened with
no-follow, or whose open descriptor fails verification, is rejected with
`session.file.permissions`; bytes from a replacement are never read. POSIX
owner and mode checks are part of v1; on a platform where the owner uid or mode
semantics are unavailable, file import fails closed with
`session.file.permissions` and headed login remains available.

The storage-state file is parsed as a strict subset of the Playwright format:

- Top level: `cookies` and `origins` only.
- Cookie fields: `name`, `value`, `domain`, `path`, `expires`, `httpOnly`,
  `secure`, `sameSite`.
- Origin entries: `origin` and `localStorage` entries with `name` and `value`.
- No `sessionStorage`, `indexedDB`, `cacheStorage` or service-worker fields.
  Their presence fails with `session.storage.file_unsupported` rather than
  being ignored.

For file import:

- Only a host-only cookie whose `domain` equals the target host is admitted. A
  leading dot, a parent domain, a different host, an identity-provider domain, a
  partitioned/CHIPS entry or an unknown scope field is rejected for that cookie
  and counted.
- Cookie scope is host and path, not port. The strict format has no `port`
  field; an entry carrying one is rejected as an unknown scope. The scenario
  seed has no separate `domain`, `path` or `expires` field.
  `PlaywrightScenarioSession` installs it with `addCookies({ url: destination })`,
  and Playwright derives the cookie host from `destination`'s hostname and the
  cookie path from that URL's directory (the pathname through its final `/`).
  Port is not part of cookie scope.
- A host-only cookie for the target host may therefore be seeded only when a
  destination on the exact `target_origin` (including its port) can express the
  file cookie's Path as that URL directory. Path `/` is expressed by the origin
  plus `/`; path `/foo/` by `/foo/` or `/foo/<segment>`; path `/foo` without a
  trailing slash has no such URL representation and is rejected with
  `session.cookie.domain_unsupported`. A parent-domain or other non-lossless
  Domain/Path scope is rejected the same way. REA does not claim cookie
  isolation between ports; a same-host request on another scheme or port is
  outside `target_origin`, so its evidence is removed and counted. A top-level
  navigation to that origin fails unless that exact origin is in the login
  allowlist; capture scope never expands beyond `target_origin`.
- Cookie names and values must be valid UTF-8 strings without NUL, CR/LF or `;`.
  The `path` must start with `/`; `sameSite` is exactly `Strict`, `Lax` or
  `None`; `expires` is `-1` (session) or a finite future timestamp. A malformed
  entry fails with `session.cookie.invalid`; it is not installed.
- `HttpOnly` and `SameSite` are passed to the scenario seed and are never
  weakened. Playwright derives `Secure` from the destination URL's scheme, not
  from the seed's `secure` field: an HTTPS destination installs a Secure cookie,
  while an HTTP destination cannot. A file entry with `secure: true` for an HTTP
  target is rejected with `session.cookie.invalid`; `SameSite=None` therefore
  requires an HTTPS target. Expired cookies are rejected. `__Host-` names
  require host-only scope, path `/` and a Secure destination; `__Secure-` names
  require a Secure destination.
- The destination uses the target origin and a path chosen as above. A cookie
  whose Domain/Path scope cannot be represented losslessly is rejected with
  `session.cookie.domain_unsupported`.
- Expiry is checked but not carried by the seed: the scenario contract has no
  `expires` field, so every file-seeded cookie is run-scoped. This is a stated
  limitation, not a claim that the original persistence survives.
- Only localStorage blocks whose origin equals the target are admitted; other
  origins are dropped and counted. If no target state remains, the run fails
  with `session.file.empty`.

Limits: at most 300 cookies and 256 KiB of cookie bytes; at most 10,000
localStorage entries and 4 MiB of localStorage; at most 1 MiB for one name plus
value; at most 512 KiB for the file. Exceeding a limit fails closed with
`session.file.too_large` or `session.file.invalid`.

### Secret admission and handoff

Secret admission is a separate, explicit step between a validated session and a
capture. It determines exactly which values become declared secrets, assigns
them references, and places them only in memory and the one-run channel outside
the disposable browser profile; the profile is the only permitted on-disk copy.
Admission is explicit rather than an automatic export of the browser profile,
and it is not the same thing as writing a storage-state file.

Admission sources:

- **Storage-state file:** the cookie and localStorage values that survive the
  strict file filter above. Only exact-target, host-only cookies and
  target-origin localStorage values are admitted; sessionStorage and rejected
  entries are never read into the admission set.
- **Headed login:** after a successful preflight, Studio inspects the owned
  target page's top-level origin with CDP. It reads the cookies the context would
  send to a target-origin request, including parent-domain cookies effective for
  the target, and the string values in that page's `localStorage` and
  `sessionStorage`. Identity-provider-only cookies, cookies outside the target
  host or its parent domains, other pages, iframes, workers, IndexedDB,
  CacheStorage and service-worker bodies are not enumerated. It uses CDP
  storage inspection in the owned context, not `document.cookie`, an
  application script or a storage-state export.

Admission rules:

- Each distinct admitted value gets a random `session_secret_*` reference,
  generated independently of the value. References are at least 128 bits,
  unique for the run, stable for that run and carry no cookie name, storage key,
  account identity, value hash, prefix, suffix or length. Duplicate values share
  one reference. Empty values are not admitted.
- The admission set is bounded: at most 300 cookies and 256 KiB of cookie value
  bytes, at most 10,000 localStorage entries and 4 MiB of localStorage value
  bytes, at most 10,000 sessionStorage entries and 4 MiB of sessionStorage value
  bytes, at most 1 MiB for one value, and at most 8 MiB total. Exceeding a limit
  fails with `session.secret.admission_failed` before any capture starts.
- Outside the disposable browser profile, the values exist only in Studio and
  capture-stage process memory and in the one-run channel. The disposable
  browser profile is the only permitted on-disk copy made by REA; the read-only
  user input file is not a copy. Studio does not copy or export the profile into
  another file. Values are not returned by `status`, written to `scenario.json`,
  logged, placed in an environment variable, passed in argv or written to any
  other temporary or project file.
- The capture stage receives an inherited, one-way pipe (or an equivalent
  in-process resolver) and reads one bounded, length-prefixed map of
  reference-to-value entries. The pipe is the only descriptor added to the
  child; all other descriptors are close-on-exec. The existing env-only resolver
  is not the admission channel; it may still resolve unrelated scenario secrets
  in other flows, but an authenticated run must fail rather than fall back to
  environment variables, argv or disk. The pipe is closed after the single read
  and destroyed on every terminal path. Values are never written to a log, status
  response, scenario, evidence file or telemetry.
- The scenario carries secret references only, and a declaration that names an
  admitted reference must not require an environment-variable name. This is a
  required extension to the scenario secret contract, not an assumption that the
  current env resolver can carry the admitted set.
- Values are redacted from captured text, URLs, headers and bodies in their raw,
  percent-encoded, JSON-string-escaped and HTML-escaped forms. For DOM and
  accessibility, R21 is stricter: content is withheld, not merely redacted.
  Storage value states become `redacted-secret`; no raw-value digest, prefix,
  suffix or exact length is published for an admitted session value. Errors name
  the kind and index, never the name, domain, path or value, and the channel is
  dropped before the result is returned.

Admission is deliberately scoped. IndexedDB, CacheStorage, service-worker
bodies, other pages, iframes, browser history, autofill/password-manager data and
partitioned cookies the browser does not report for the target top-level context
are preserved in the headed browser but are not enumerated as secrets. The
package therefore states that redaction covers admitted cookie and Web Storage
values, not every byte of browser state, and it never copies those stores. A
value that exists only in an unenumerated store and is also rendered as text may
not be detected; no screenshot is taken and the limitation is recorded.

### Cookie and storage boundary

For authenticated runs, names and values have different destinations. Values are
admitted as secrets; names, domains, paths and keys are metadata needed to install
or redact state and may appear in the package only through the existing redacted
storage projection.

| Data                                                                   | Process memory, disposable profile and local scenario                                                                                                                                                                                               | Capture evidence                                                                                                                                                                                                                 | Blueprint package                                                                                                                                                                                         |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cookie values                                                          | Admitted value or `session_secret_*` reference; outside the disposable profile, raw value only in memory and the one-run channel.                                                                                                                   | `redacted-secret`; no raw value, digest or exact length.                                                                                                                                                                         | Absent.                                                                                                                                                                                                   |
| Cookie names, domains, paths, flags                                    | Memory holds the file's Domain/Path/expiry for filtering; the local scenario seed carries only `name`, a value reference, `destination`, `http_only`, `secure` and `same_site`. It has no `domain`, `path` or `expires`. Never displayed in the UI. | Existing step storage evidence (`surface/storage.json`): name, domain, path, `secure`, `http_only` and `same_site`; admitted values are `value_state: "redacted-secret"` with no fingerprint, digest or exact length; no expiry. | `surface/storage.json` keeps that redacted metadata; `data.storage_keys` keeps cookie name and domain; `BLUEPRINT.md` prints those names/domains. No raw value.                                           |
| localStorage/sessionStorage keys                                       | Needed for the local seed; never displayed.                                                                                                                                                                                                         | Existing redacted storage metadata: name; admitted values are `redacted-secret` with no fingerprint.                                                                                                                             | `surface/storage.json` keeps redacted names and `redacted-secret` value states; `data.storage_keys` is a derived origin/key projection, not an aggregate-only count. No raw value, fingerprint or digest. |
| localStorage/sessionStorage values                                     | Admitted value or reference; outside the disposable profile, raw value only in memory and the one-run channel.                                                                                                                                      | `redacted-secret`; no raw value, digest or exact length.                                                                                                                                                                         | Absent.                                                                                                                                                                                                   |
| IdP cookies, IdP storage and IdP origins                               | Never admitted; only the login allowlist holds an identity-provider origin in memory.                                                                                                                                                               | Excluded with the foreign-origin evidence; no origin or URL retained.                                                                                                                                                            | Absent; not even the allowlist or an identity-provider hostname.                                                                                                                                          |
| OAuth/SAML codes, tokens, state, nonce, assertions                     | Not admitted unless the same string is also an admitted target storage value; never separately enumerated.                                                                                                                                          | URL parameters stripped; bodies absent; no token, code, state, nonce or assertion.                                                                                                                                               | Absent.                                                                                                                                                                                                   |
| `Cookie`, `Set-Cookie`, `Authorization`, `Proxy-Authorization` headers | Never created by Studio and never read from a seed.                                                                                                                                                                                                 | Removed case-insensitively; no header value.                                                                                                                                                                                     | Absent.                                                                                                                                                                                                   |
| Secret references                                                      | Local scenario and in-memory map only.                                                                                                                                                                                                              | May appear only in local diagnostic metadata, never with a value; packaged artifacts omit them.                                                                                                                                  | Absent.                                                                                                                                                                                                   |
| Exact value length or digest                                           | Bounded internally for limits.                                                                                                                                                                                                                      | Not published for an admitted value; `redacted-secret` only.                                                                                                                                                                     | Absent.                                                                                                                                                                                                   |

The local scenario may contain cookie names, storage keys and
`session_secret_*` references because the capture child needs them to seed and
redact. The **packaged** scenario is a redacted projection: it removes every
session seed, every reference and the allowlist. A package that still contains a
seed, reference or identity-provider origin fails verification. Storage
metadata follows the existing redacted browser-scenario projection.

### Identity-provider and OAuth evidence boundary

The capture stage is scoped to `target_origin` only. The login allowlist is
consumed by the Studio login window and is never passed to the capture process.
Before any capture result, evidence file or package is written, Studio runs a
deterministic evidence filter and then a package verifier. The filter is not a
best-effort redactor and does not infer identity from text.

**Origin rule.** Any artifact whose origin is not exactly `target_origin` is
removed: documents, frames, requests, responses, redirect hops, resources,
scripts, workers, WebSockets, console locations, Web Storage entries and flow
nodes. Cookie entries are admitted only when target-effective; identity-provider
and unrelated-domain cookies never enter evidence. The filter retains only a
bounded count of removed items, never their origin,
URL, title or content. If the top-level captured document or a capture-time
top-level navigation leaves `target_origin`, the run fails with
`session.origin.not_allowed`; it does not package the remaining target evidence.
A redirect chain with any foreign hop is removed as a chain, not partially
retained.

**OAuth/SAML rule.** In every retained URL, the query and fragment values for
the following fixed protocol parameters are removed: `response_type`,
`client_id`, `redirect_uri`, `scope`, `code`, `state`, `nonce`, `error`,
`error_description`, `error_uri`, `id_token`, `access_token`, `refresh_token`,
`token`, `session_state`, `iss`, `login_hint`, `SAMLRequest`, `SAMLResponse`,
`RelayState`, `assertion`, `client_info`, `code_verifier` and `response_mode`.
Parameter names may remain only without values; if a URL cannot be represented
without a value, the URL is withheld. A target-origin path that is a known login, SSO, OAuth authorization or OAuth
callback boundary fails the capture with `session.auth.wall`; it is not packaged
as application evidence. Fragments are checked as well as queries.

**Header, body and source rule.** `Cookie`, `Set-Cookie`, `Authorization`,
`Proxy-Authorization` and `Referer` headers are removed case-insensitively.
Header evidence is reduced to media type, length and content-encoding; CSP, Link,
policy and agent-hint projections are withheld for authenticated runs. Request
and response bodies, body shapes, source contents, source maps, console text,
WebSocket payloads, DOM text and accessibility names are not packaged. Only
metadata and structural projections may remain.

**Package rule.** The package may record `target_origin`, the source kind, the
preflight result, existing redacted storage evidence and descriptive `limits`
entries. It MUST NOT record the `allowed_origins` list, an identity-provider
origin or hostname, the login URL, an OAuth/SAML parameter value, a callback URL,
a secret reference or an admitted value. The package verifier scans every
text/JSON artifact, including the packaged scenario, flows, ledger and manifest,
for the allowlisted non-target origins, the admitted values and any URL that
still carries a value for one of those parameters. A hit that cannot be removed
without destroying required evidence fails with `session.evidence.unsafe`; no
partial package is published. The current package has no typed marker grammar;
it states these limits as descriptive entries in `limits` (target-origin-only
evidence, identity-provider evidence withheld, OAuth/SAML parameter values
stripped, bodies withheld). If the proposed session extension is implemented,
the same facts are `session.evidence_scope`, `session.identity_provider`,
`session.oauth_parameters` and `session.bodies` with those values. The exact
schema belongs to the extension; the current package MUST NOT be required to
contain a `session` object.

### Authentication preflight

Authentication preflight is required and runs after `confirm` for a headed
session, or after seeding for a file, and before any capture stage starts. It is
a read-only navigation to the target URL in the Studio-owned browser:

- The final URL's origin must equal `target_origin`. The allowlist governs login
  navigation, not capture scope. Every hop in the redirect chain is checked
  against the allowlist; a foreign hop fails even if the final URL returns to the
  target. The final URL must not leave the target origin.
- It must not match a login, SSO or OAuth path, query or fragment. Detection
  covers same-origin pages, not only cross-origin redirects. The redirect chain
  and the main-document response are both checked. An identity-provider final
  page, an OAuth callback query and an implicit-flow fragment all fail.
- The response must not be an explicit authentication failure (401 or 403), and
  the page must not be a login wall. A visible login form on a protected page is
  treated as a failure even if the URL looks like the application; false
  positives fail closed.
- A password field alone is not enough to declare a login wall, because account
  settings pages contain one. The preflight combines URL, redirect, response and
  form markers. The user's confirmation applies only to headed login and never
  substitutes for these checks.
- The preflight performs no clicks, form submissions, storage writes or
  application actions. It records only `status`, `final_origin`,
  `redirect_hops_checked`, `allowlist_size`, the check names and limitations in
  the session status; it does not return page text, field values, cookies, the
  allowlist or account identity.
- Every top-level page or popup in the owned context must be on an allowed
  origin; the target page must be on `target_origin`. A popup that leaves the
  allowlist fails the session before capture.
- The preflight verifies the application surface, not the account or tenant. The
  UI warning and the package state that no account identity was verified.
- Only a successful preflight may transition to `admitting` (headed) or
  `connecting` (file) and start a capture. The capture stage receives only
  `target_origin` as its observation scope; the login allowlist is not passed. If
  authentication cannot be verified, the run fails with `session.auth.wall`,
  `session.auth.requires_headed_login` or `session.origin.not_allowed`, closes
  the browser and produces no blueprint. It does not capture a login page as if
  it were the application.

### Error contract

File admission may reject individual entries and report the named code while
the run proceeds with remaining target state. A run fails when no target state
remains or authentication cannot be verified.

| Code                                       | Meaning                                                                                                                                                                                                                     |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.source.invalid`                   | Unknown source or invalid source-specific field.                                                                                                                                                                            |
| `session.origin.mismatch`                  | Target is not the start URL's origin, or an allowed origin is not canonical/exact, is duplicated, exceeds the list bound, or the list does not include the target.                                                          |
| `session.origin.not_allowed`               | A top-level navigation, popup, redirect hop or capture navigation left the allowed or target origin.                                                                                                                        |
| `session.sso.requires_headed_login`        | A file-based session reaches an SSO/login boundary.                                                                                                                                                                         |
| `session.auth.requires_headed_login`       | Authentication needs state a file cannot carry (including IDB/SW).                                                                                                                                                          |
| `session.session_storage.file_unsupported` | A file carries sessionStorage, or the app requires it.                                                                                                                                                                      |
| `session.storage.file_unsupported`         | A file carries IndexedDB, CacheStorage or service-worker state.                                                                                                                                                             |
| `session.cookie.domain_unsupported`        | A cookie entry has a parent-domain or otherwise non-lossless scope; it is not installed.                                                                                                                                    |
| `session.cookie.invalid`                   | A cookie name, value, path, expiry or flag is malformed; it is not installed.                                                                                                                                               |
| `session.cookie.expired`                   | A cookie entry is expired and is not installed.                                                                                                                                                                             |
| `session.file.empty`                       | No target cookie or target localStorage entry remains after filtering.                                                                                                                                                      |
| `session.file.invalid`                     | Malformed, unknown-shape, wrong-format or unreadable file.                                                                                                                                                                  |
| `session.file.permissions`                 | File is not owned by the user, not mode `0600`, is a symlink, or does not resolve to a verified regular file on the opened descriptor; also used when the platform cannot provide the owner/mode check. No content is read. |
| `session.file.too_large`                   | File or a storage limit is exceeded.                                                                                                                                                                                        |
| `session.auth.wall`                        | Final page or captured navigation is a login wall, identity-provider page, OAuth/SAML boundary or explicit authentication failure.                                                                                          |
| `session.expired`                          | Login window timed out or the run outlived its one-run session.                                                                                                                                                             |
| `session.cancelled`                        | User cancelled the handoff.                                                                                                                                                                                                 |
| `session.csrf.invalid`                     | Missing or wrong CSRF token, Host/Origin or method on a session route; no state changed.                                                                                                                                    |
| `session.state.invalid`                    | Confirm or cancel is invalid for the current state, including replay.                                                                                                                                                       |
| `session.secret.admission_failed`          | Session values could not be read or bounded, the pipe is unavailable or inherited by the wrong process; no capture.                                                                                                         |
| `session.cdp.unavailable`                  | The Studio-issued CDP endpoint or owned target is unavailable.                                                                                                                                                              |
| `session.evidence.unsafe`                  | The post-capture filter cannot remove a foreign origin, identity-provider/OAuth artifact or admitted value; no package.                                                                                                     |
| `session.connect.target_mismatch`          | The capture target is not the Studio-owned target; no capture.                                                                                                                                                              |
| `session.cleanup.failed`                   | A resource could not be removed; the result must not claim success.                                                                                                                                                         |
| `session.capture.failed`                   | The ordinary capture failed after authentication.                                                                                                                                                                           |

## Requirements

- **R1.** Studio MUST offer exactly the two sources in this specification. It
  MUST NOT read the user's normal browser profile, accept a raw `Cookie` header
  or reuse a previous REA session. It MUST NOT attach to a user-supplied CDP
  endpoint, target ID or browser profile. The only CDP attachment permitted is
  the local endpoint Studio minted for the current session and target.
- **R2.** Headed login MUST be a Studio-owned session: a new temporary profile,
  visible while the user signs in, an explicit confirmation through the Studio
  endpoint, and a capture stage that attaches by CDP to the same browser. The
  capture stage MUST NOT start, replace or close that browser.
- **R3.** Storage-state import MUST open a local path once with no-follow
  semantics, verify owner, mode `0600`, regular-file type and size on the open
  descriptor, read at most 512 KiB from that same descriptor and never re-open
  the path. It MUST use the strict admitted subset and never upload or render
  values.
- **R4.** The captured target MUST be exactly the scenario start URL's origin.
  Allowed origins MUST be canonical, explicit and bounded; they govern top-level
  login navigation, not capture scope. Wildcards, parent domains, userinfo, paths
  and duplicates are rejected. Every top-level page, popup and redirect hop MUST
  be checked, and the capture stage MUST use
  only `target_origin` as its observation scope. The list is immutable for the
  session.
- **R5.** Session state MUST last one run and MUST NOT be written to durable
  storage. The authenticated browser's owner-only temporary profile is the only
  permitted on-disk copy; it MUST be removed on success, failure, timeout and
  cancellation, and the secret channel is destroyed with it. The user-supplied
  storage-state file remains the user's read-only input and is never copied.
- **R6.** Session values MUST undergo explicit admission before capture and
  become random run-scoped secret references. Outside the disposable browser
  profile, they MUST exist only in process memory and travel in the one-run
  in-memory channel over a close-on-exec one-way pipe; the profile is the only
  permitted on-disk copy and Studio MUST NOT copy or export it into another
  file. The scenario file, environment, argv, logs, errors, status, evidence and
  the package MUST contain no values, value-derived digests, prefixes, suffixes
  or exact lengths. Admission failure MUST abort the run rather than capture
  unredacted data.
- **R7.** SSO MUST use headed login only. A file-based SSO attempt MUST fail
  before a blueprint is produced.
- **R8.** Headed login MUST preserve sessionStorage, IndexedDB, CacheStorage and
  service workers in the capture context. Storage-state import MUST NOT claim
  those stores.
- **R9.** Every authenticated run MUST produce no screenshot, and the package
  MUST state that limitation in `limits` (or `session.screenshot` after the
  proposed extension). Public runs MUST retain the existing screenshot policy.
- **R10.** Authentication MUST be verified after headed confirmation and before
  any capture, including same-origin login paths, every redirect hop, OAuth/SAML
  queries or fragments, login forms and explicit authentication failures. The
  preflight MUST be read-only and MUST fail closed; confirmation alone is never
  verification.
- **R11.** The package MUST state the session source, target origin,
  verification result and limitations. The current contract can carry those
  statements only as descriptive `limits` entries; the proposed session
  extension may add structured fields. The package MUST contain no session
  material, account identity, identity-provider origin or URL, OAuth/SAML
  material, secret reference, or account-scoped DOM/accessibility content.
  Storage evidence uses the existing redacted browser-scenario projection.
  `surface/storage.json` carries the cookie name, domain, path, `secure`,
  `http_only` and `same_site`, plus local/session-storage names;
  `data.storage_keys` carries the derived name/domain/key view. Every admitted
  value is `value_state: "redacted-secret"` with `value_sha256: null`; the
  package carries no raw value, value-derived digest, fingerprint, prefix,
  suffix or exact length. Expiry is not emitted.
- **R12.** Acceptance checks that require the session MUST be marked
  `requires: "session"` in an optional `requires` field on the check; the six
  existing `kind` values remain unchanged. The runner MUST skip such a check
  before dispatch with reason `requires:session`, and a skipped check MUST NOT
  make the package `complete`. Unknown `requires` values MUST fail closed.
- **R13.** The UI MUST show the exact target origin and every allowed origin, the
  authorization warning and the warning that preflight verifies the application,
  not the account or tenant. It MUST not display admitted values or secret
  references, and MUST offer the headed confirmation, cancellation and timeout.
- **R14.** The handoff MUST be local-only, MUST NOT be exposed through MCP or a
  remote API, and MUST NOT write session material to telemetry.
- **R15.** A run MUST clean up its browser process, profile, temporary files and
  secret channel; cleanup failure MUST be reported, not hidden.
- **R16.** A public run MUST behave exactly as before; this feature is inactive
  unless a handoff is selected.
- **R17.** Studio MUST expose the session API described above, including a
  one-time confirm endpoint. A headed capture MUST use `browser.mode: "connect"`
  with the Studio-issued endpoint and target; it MUST NOT use the launch-mode
  one-command path as its session mechanism. The endpoint MUST be local-only,
  ephemeral, bound to the owned target and never disclosed to the page, status,
  logs or package.
- **R18.** Session mutations MUST be CSRF-protected and bound to the exact
  Studio origin; they MUST be `POST`. `confirm` and `cancel` are also bound to
  the session handle; `start` is the handle-creating exception. GET mutations,
  cross-origin requests and `/api/web/session/*` on a non-loopback
  bind MUST be rejected without a state change. `GET /api/csrf` MUST return the
  token with `no-store` and no CORS, and MUST be unavailable on a non-loopback
  bind together with the session routes. Existing Studio routes keep their
  current protections; this feature does not add CSRF to them.
- **R19.** Secret admission MUST be a distinct, bounded step for both sources.
  Headed admission MUST read only target-effective cookies and top-level
  target-origin localStorage/sessionStorage; identity-provider cookies and other
  origins are excluded. File admission MUST use the strict filter. Values MUST
  NOT be written to an environment variable, argv or any file other than the
  disposable browser profile; that profile is the only permitted on-disk copy.
  The user-supplied input file remains read-only and is not copied. Cookie and
  storage values are redacted under the existing browser-scenario contract;
  admitted session values remain `redacted-secret`. Capture evidence preserves
  only the cookie and storage fields that the browser-scenario projection emits;
  file seeds encode the admitted host and path in `destination` and carry the
  cookie flags, but have no separate `domain`, `path` or `expires` field.
  The packaged scenario MUST remove session seeds and references, and the package
  MUST state the admission scope.
- **R20.** The confirmation endpoint MUST reject replay and every state other
  than `awaiting_user`; one handle MUST produce at most one preflight and one
  capture.
- **R21.** An authenticated run MUST NOT ship account-scoped DOM or
  accessibility content. It MAY ship a structural projection containing only
  element names, hierarchy, sibling order, aggregate counts, landmark roles,
  heading levels, control kinds, form methods and fixed-vocabulary attributes
  (`role`, `type`, `method`, `lang`). The projection MUST NOT contain text
  nodes, accessible names, labels, placeholders, `alt`, `title`, `aria-*`
  values, form values, `href`/`src`/`action` values, raw
  `id`/`class`/`name`/`data-*` values, inline styles or content-derived
  selectors. If no structural projection can be produced, the DOM and
  accessibility artifacts MUST be withheld. The package MUST state whether DOM
  and accessibility evidence is structural-only or withheld: today as
  descriptive `limits` entries, and after the proposed session extension as
  `session.dom` and `session.accessibility`. It MUST NOT be required to carry a
  `surface:` marker, because the current contract has no marker grammar.
  Redaction of admitted session values is necessary but not sufficient
  to permit content. Raw DOM/accessibility content MUST NOT be written to the
  capture result, evidence, logs or the package. There is no override in v1.
- **R22.** Authenticated evidence MUST be target-origin-only. Foreign-origin
  documents, requests, redirects, resources, workers, WebSockets, storage,
  console entries and flow nodes MUST be removed and counted without retaining
  their origins or URLs. OAuth/SAML query and fragment values MUST be stripped;
  parameter names MAY remain only without values. Auth/cookie/Referer headers,
  bodies, body shapes, source
  contents, source maps, console text and WebSocket payloads MUST NOT be
  packaged. A top-level capture navigation outside `target_origin` or to a
  login/OAuth boundary MUST fail closed. A package verifier MUST reject any
  remaining foreign origin, identity-provider origin, OAuth/SAML artifact or
  admitted value.
- **R23.** The package MUST state, in its existing `limits` entries, that
  evidence is target-origin-only, identity-provider evidence is withheld,
  OAuth/SAML parameter values are stripped and bodies are withheld. The current
  contract has no typed marker grammar, so an implementation MUST NOT require
  tokens such as `evidence:target-origin-only`. If the proposed session
  extension is implemented, it MUST also carry those facts in
  `session.evidence_scope`, `session.identity_provider`,
  `session.oauth_parameters` and `session.bodies`. The package MUST NOT record
  the login allowlist, an identity-provider hostname, a callback URL, a secret
  reference or an admitted value.
- **R24.** Secret references MUST be random, at least 128 bits, run-scoped and
  value-independent. Redaction MUST cover raw, percent-encoded,
  JSON-string-escaped and HTML-escaped forms. For an admitted value, no
  value-derived digest, fingerprint, prefix, suffix or exact length may be
  published. The admission scope MUST exclude
  IndexedDB, CacheStorage, service-worker bodies, other pages/iframes, history,
  autofill and partitioned cookies not reported for the target top-level context,
  and the package MUST state that limitation.
- **R25.** The Studio page MUST send a `Content-Security-Policy` with
  `frame-ancestors 'none'` and `X-Frame-Options: DENY`; the protected-app flow
  MUST not be embeddable and MUST require an explicit user gesture to confirm.

## Threat model

### Assets and trust boundaries

Assets: session cookies and tokens; OAuth/SAML authorization material; account
data and personal data visible in the application; the user's other accounts; the
local filesystem; blueprint consumers who receive the package.

Trust boundaries:

1. The local Studio page and its local server.
2. The Studio server and the capture child process.
3. The capture browser, the target application and its third-party scripts, and
   identity providers.
4. The finished package and a later rebuild or acceptance consumer.

The target application is trusted with its own session. A compromised target can
read its origin's storage and exfiltrate it; REA's redaction does not control that
boundary. A compromised allowed identity provider is outside REA's control too.

### Threats and mitigations

| ID  | Threat                                                                                                            | Impact                                                                 | Mitigation                                                                                                                                                                                                                                                       | Residual risk                                                                                                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Reading the everyday browser profile or attaching to an arbitrary CDP target                                      | Broad account compromise; unrelated cookies                            | Only the two handoff sources; owned temporary profile; no profile import or user-supplied CDP attach. The only CDP attachment is the Studio-issued local endpoint for the current target.                                                                        | A user can still export a file from another browser deliberately.                                                                                                                                                                   |
| T2  | Session file stolen from disk or logs                                                                             | Account takeover                                                       | Path-only input, `0600`, regular file, no symlink, size cap; no upload, no copy, no logs; delete profile.                                                                                                                                                        | Same-user malware can read the user's input file.                                                                                                                                                                                   |
| T3  | Token value or exported storage metadata appears in evidence, a header, URL, error or package                     | Credential or account leak                                             | Random refs; admitted values redacted to `redacted-secret`; raw and encoded/escaped variants redacted; existing storage metadata follows the browser contract; no screenshot.                                                                                    | A target can reflect a secret in an unforeseen encoding; unusual encodings are not exhaustively covered.                                                                                                                            |
| T4  | Cross-origin cookie injection or redirect/popup to an attacker                                                    | Credential sent to the wrong host; wrong capture                       | Canonical exact allowlist; every top-level page/popup/redirect hop checked; host-only file cookies; capture scope target-only; fail closed.                                                                                                                      | The target or an allowed origin can be compromised; DNS/network attackers are outside this boundary.                                                                                                                                |
| T5  | SSO or parent-domain cookies are approximated by a file                                                           | Session looks valid but is incomplete                                  | SSO is headed-only; parent-domain cookies rejected; auth preflight fails closed.                                                                                                                                                                                 | A headed user can still log into the wrong account.                                                                                                                                                                                 |
| T6  | Storage-state file lacks sessionStorage/IndexedDB, yet capture is called authenticated                            | False blueprint claim                                                  | File contract admits only cookies and localStorage; auth preflight; `requires_headed_login` repair.                                                                                                                                                              | An app may have undiscovered state; the final page check is the backstop.                                                                                                                                                           |
| T7  | Screenshot, DOM, accessibility or exported storage metadata exposes account data or PII                           | Privacy breach in a shared package                                     | No screenshot; structural DOM/accessibility only or withheld; storage metadata follows the existing redacted browser contract.                                                                                                                                   | Structural shape, element counts and retained storage metadata can still reveal application state or volume.                                                                                                                        |
| T8  | Login page is captured as the application                                                                         | Blueprint describes the wrong surface                                  | Same-origin login-path/OAuth/form checks, HTTP auth-failure checks, explicit user confirmation.                                                                                                                                                                  | Heuristic false positives are possible; fail-closed is preferred.                                                                                                                                                                   |
| T9  | Capture mutates or deletes account data                                                                           | Data loss or side effects                                              | Read-only preflight; capture actions are explicit; destructive actions require separate confirmation.                                                                                                                                                            | A user-approved action can still be destructive.                                                                                                                                                                                    |
| T10 | Malicious, oversized or swapped storage-state file                                                                | Crash, path escape, unwanted state                                     | Open once with no-follow; verify owner/mode/type/size on the descriptor; read bounded bytes from it; strict parser; size/count limits; exact origin filter.                                                                                                      | A same-user process can modify the file before the open; the opened content is still user-controlled.                                                                                                                               |
| T11 | Profile or process survives cancellation                                                                          | Session persists on the machine                                        | Owned temp profile, child process tree, cleanup lease, timeout, explicit cleanup error.                                                                                                                                                                          | OS kill or power loss can leave a directory; a later cleanup sweep is still needed.                                                                                                                                                 |
| T12 | Package or acceptance claims more than the session proved                                                         | False confidence in a rebuild                                          | Session limits; `requires: "session"`; skipped checks; test fixture guidance; no session in package.                                                                                                                                                             | A consumer can ignore the limitation and treat a partial package as complete.                                                                                                                                                       |
| T13 | Same-user process, compromised host or root reads memory/files                                                    | Full session compromise                                                | One-run lifetime, no disk, least authority, no normal profile.                                                                                                                                                                                                   | Out of scope; cannot be prevented by REA.                                                                                                                                                                                           |
| T14 | Cross-site request starts, confirms, cancels or captures                                                          | Unwanted browser launch or capture; denial of service                  | Exact Origin/Host, per-process CSRF header, no state-changing GET, loopback-only session API, no CORS.                                                                                                                                                           | Same-origin XSS or a compromised browser can still act; existing non-session capture routes are outside this CSRF scope and keep their current protections.                                                                         |
| T15 | Capture connects to a stale, wrong or user-supplied CDP target                                                    | Captures the wrong account or page                                     | Endpoint and target are Studio-minted, local-only, handle-bound and never user-supplied; target is validated; close invalidates the handle.                                                                                                                      | A same-user local process can reach a local CDP endpoint.                                                                                                                                                                           |
| T16 | Identity-provider or OAuth/SAML evidence reaches evidence or the package                                          | Authorization code/token leak; IdP/tenant disclosure; account takeover | Capture scope is target-origin only; foreign-origin evidence dropped and counted; fixed OAuth/SAML parameter values stripped from query/fragment; auth/cookie/Referer headers removed; bodies/source/console withheld; package verifier fails closed.            | A target-origin path, body or custom parameter can contain a code/token the fixed rule does not recognize; bodies are withheld, but paths remain a residual.                                                                        |
| T17 | Allowlist bypass through redirect, popup, lookalike host, IDN, default port, trailing dot or final-URL-only check | Credentials sent to the wrong host; wrong origin captured              | Canonical exact origins; no wildcard/userinfo/path; every top-level page, popup and redirect hop checked before continuing; final URL must be target; capture scope target-only.                                                                                 | An allowed origin or the target itself can be compromised; DNS/network attackers are outside this boundary.                                                                                                                         |
| T18 | Cookie overreach or session fixation through IdP, parent-domain, partitioned, expired or injected cookies         | Wrong account or cross-account contamination                           | Headed admission only target-effective cookies; IdP-only excluded; file host-only and seed-representable; flags and expiry enforced; `Secure` derived from the destination scheme; no raw Cookie header; one-run profile; admitted values are `redacted-secret`. | Headed parent-domain cookies are trusted because SSO needs them; a compromised sibling subdomain can toss a cookie.                                                                                                                 |
| T19 | Secret leak through names, keys, lengths, digests, logs, env, argv, inherited descriptors or unenumerated storage | Session or account compromise                                          | Values only as random refs in a close-on-exec one-way pipe; no env/argv/disk/logs/status; raw/encoded/escaped variants redacted; `redacted-secret`; admission scope stated.                                                                                      | A cookie/storage name or key that itself carries a secret is retained as metadata and is not distinguishable from an identifier; process memory, host compromise, IndexedDB/CacheStorage/SW and unusual encodings are out of scope. |
| T20 | Login CSRF or account/tenant mismatch: user confirms an attacker-controlled or wrong account                      | False authenticated blueprint; actions in the wrong account            | Exact target and allowlist shown before launch; explicit authorization; confirmation is user assertion; preflight verifies the app, not identity; read-only default; package claims no account identity.                                                         | The user can still confirm the wrong account or tenant; REA cannot verify identity.                                                                                                                                                 |
| T21 | Web content or another local principal reaches the unauthenticated CDP endpoint                                   | Browser control; cookie/session theft                                  | Local-only ephemeral endpoint; unguessable browser ID; endpoint/target never in status/package/logs; owned-target validation; close on every path.                                                                                                               | Same-user local processes can read DevToolsActivePort or scan loopback; host compromise is out of scope.                                                                                                                            |
| T22 | Storage-state path is swapped between validation and read                                                         | Reads an attacker-controlled file; bypasses owner/mode checks          | Open once with no-follow, verify and read the same descriptor, cap bytes, never re-open; fail closed on change.                                                                                                                                                  | A same-user process can modify the file before the open; the opened content is still user-controlled.                                                                                                                               |
| T23 | The authorized target or its third-party scripts exfiltrate the session                                           | Account takeover outside REA's control                                 | One-run disposable profile; no persistence; read-only; target-only scope; no IdP evidence; user authorization.                                                                                                                                                   | A malicious or compromised target can read its own origin storage and send it anywhere; cannot be prevented by REA.                                                                                                                 |
| T24 | A malicious page frames the Studio confirmation UI and tricks the user into start, confirm or cancel              | Unwanted session, confirmation or cancellation                         | `frame-ancestors 'none'` and `X-Frame-Options: DENY`; no embeddable protected-app flow; explicit user gesture; exact origin and allowlist visible.                                                                                                               | Same-origin XSS or a compromised browser can still act; framing controls do not stop that.                                                                                                                                          |

### Security boundaries

The implementation MUST enforce all of the following:

- Local-only operation; no network exposure of the session handoff, no MCP tool,
  no cloud upload and no telemetry. The session API and `GET /api/csrf` are
  disabled unless Studio is bound to a literal loopback address. Existing Studio
  routes keep their current protections.
- CSRF and origin binding on session mutations: exact Studio origin,
  per-process token in `X-REA-CSRF`, session handle in `X-REA-Session`, no state
  change before the check passes, and no state-changing GET. Session mutations
  are POST-only.
- Studio pages deny framing with `frame-ancestors 'none'` and
  `X-Frame-Options: DENY`; the protected-app confirmation requires a user
  gesture and is never embeddable.
- Studio owns the browser and CDP endpoint; capture attaches to that endpoint
  and target only, and must not launch or close it.
- An explicit, bounded secret admission step runs before capture, and the
  package records the admission scope rather than claiming exhaustive redaction.
- Explicit user authorization before the browser starts; the exact target origin
  and every allowed origin are visible in the Studio UI, together with the
  warning that preflight verifies the application, not the account or tenant.
- Canonical exact origins and a bounded immutable allowlist; no `*`, userinfo,
  path or duplicate; every top-level page, popup and redirect hop checked; no
  arbitrary redirect following with credentials; capture scope fixed to
  `target_origin`.
- Authenticated evidence is target-origin-only. Foreign-origin evidence,
  identity-provider origins/URLs, OAuth/SAML parameter values, auth/cookie/
  Referer headers, bodies, body shapes, source contents, source maps, console
  text and WebSocket payloads are removed before serialization; the package
  verifier fails closed. The package states target-origin-only evidence,
  identity-provider withholding and OAuth/SAML parameter stripping in its
  `limits`; the proposed session extension may carry the same facts in structured
  fields.
- A new temporary browser profile with owner-only permissions; no extensions,
  sync, password manager or existing profile; removal after the run. This
  disposable profile is the only permitted on-disk session copy; the
  user-supplied input file is read-only and is not copied. There is no durable
  session store.
- Storage-state file opened once with no-follow; owner/mode/type/size checked
  and bytes read from the same descriptor; no path re-open.
- Cookie flags are validated. `HttpOnly` and `SameSite` are passed to the seed;
  Playwright derives `Secure` from the destination scheme, so a Secure cookie
  cannot be installed for an HTTP target and such an entry is rejected.
  `SameSite=None` requires an HTTPS target; expired/partitioned/unsupported
  entries are rejected; `__Host-`/`__Secure-` names are not weakened; file
  cookies are host-only; headed admission is target-effective only.
- Outside the disposable browser profile, session values exist only in process
  memory and the one-run channel; scenario and interfaces carry random run-scoped
  refs. The profile is the only permitted on-disk copy. No admitted value,
  value-derived digest, prefix, suffix or exact length in `scenario.json`,
  `.env`, argv, logs, errors, status, evidence or package.
- Admitted session values are redacted in storage evidence under the existing
  browser-scenario contract; the packaged scenario removes session seeds,
  references and the allowlist.
- CDP endpoint local-only, ephemeral, bound to the owned target, never disclosed
  to page/status/logs/package; closed on every terminal path.
- No screenshot for an authenticated run.
- No account-scoped DOM or accessibility content; only a structural projection
  or a statement that it was withheld. Text, labels, placeholders, `alt`/`title`/`aria-*`
  values, form values, DOM/accessibility URLs, raw
  `id`/`class`/`name`/`data-*` values and content-derived selectors are not
  shipped. Raw DOM/accessibility content is never written to the capture result,
  evidence, logs or the package.
- Authentication preflight and fail-closed handling of login pages,
  identity-provider pages, OAuth/SAML queries or fragments, 401/403 responses
  and ambiguous page states; every redirect hop and top-level popup is checked.
- One run per handoff; no resume, no refresh, no silent retry with a stale
  session.
- The target is trusted with its own session. A compromised target can
  exfiltrate it; this is stated as a residual risk, not mitigated by redaction.
- Read-only by default; mutating actions require explicit user intent.
- Cleanup on every terminal path; cleanup failure is visible and prevents a
  success claim.
- No claim of `complete` for an acceptance check that requires a session.

## Blueprint and acceptance behavior

**Current package contract.** The existing `rea.blueprint` schema has no
`session` object and no typed package-marker grammar. Its limit field is
`limits: string[]` with human-readable entries, its unavailable-evidence field
is `evidence_limits`, and its storage projection is `data.storage_keys` plus
`surface/storage.json`. `BLUEPRINT.md` renders those entries. A current package
therefore states the session facts only as descriptive `limits`; it cannot be
required to contain a `session` object or tokens such as
`evidence:target-origin-only`.

**Proposed extension.** The following block is the schema extension this
specification would add; it is not present in the current compiler, schema or
verifier. Until that extension is implemented, the same facts belong in the
existing `limits` array, and a package MUST NOT be rejected merely for lacking a
`session` object.

```json
{
  "session": {
    "source": "headed_login",
    "target_origin": "https://app.example.test",
    "authentication": "verified",
    "redaction": "session_values",
    "screenshot": "withheld",
    "dom": "structural-only",
    "accessibility": "withheld",
    "evidence_scope": "target-origin-only",
    "identity_provider": "withheld",
    "oauth_parameters": "stripped",
    "bodies": "withheld"
  },
  "limits": [
    "No authenticated session state is packaged.",
    "Redaction covers admitted cookie and Web Storage values only.",
    "No screenshot was produced for the authenticated surface.",
    "DOM and accessibility evidence is structural-only or withheld.",
    "Evidence is target-origin-only; identity-provider evidence, OAuth/SAML parameter values and bodies are withheld."
  ]
}
```

The current package has only the `limits` part; the `session` object is proposed.
If it is implemented, its fields are fixed as shown, and `limits` remains the
human-readable summary. The invariants apply either way: no admitted session
value, account identity, session handle, profile path, storage-state file,
identity-provider origin or URL, OAuth/SAML value, allowlist or secret reference
may appear. Storage metadata follows the existing redacted projection. `dom` and
`accessibility` are each `structural-only` or `withheld`; the current `limits`
must state which, without a required marker spelling.

Consequences for the blueprint:

- Claims about the protected surface are `observed` only for this run and carry
  the session limitation.
- The completeness report and gate record the withheld screenshot. The package
  must not claim visual evidence it does not have.
- The package must state whether the DOM and accessibility evidence is
  `structural-only` or `withheld`. It never claims text, labels, URLs or
  selectors it does not hold.
- Acceptance criteria that need the authenticated session are marked
  `requires: "session"`, are skipped with reason `requires:session`, and cannot
  make the package `complete`.
- DOM acceptance checks use structural selectors only. A criterion that needs a
  visible label, accessible name or URL is `requires: "session"` or an explicit
  boundary; no content-derived selector is emitted.
- Rebuild and acceptance guidance uses a local fixture or a dedicated test
  account supplied outside the package. The production session is not a
  reproducible input. Visible labels and account content come from that fixture,
  not from the package.
- The package must state that redaction covers admitted cookie and Web Storage
  values; IndexedDB, CacheStorage, service-worker bodies and other unenumerated
  state are preserved only in the disposable browser and are not claimed as
  exhaustively redacted.
- The package does not name the identity provider, its origins or the login
  allowlist, and it does not carry OAuth/SAML query, fragment or body material.
- Storage evidence follows the existing redacted browser-scenario contract:
  admitted session values are `redacted-secret`; `surface/storage.json` retains
  the redacted names, domains, paths and flags, but no fingerprint or digest for
  an admitted value; `data.storage_keys` retains the derived name/domain/key
  view. The packaged
  scenario removes session seeds and references.
- The target is trusted with its own session; a compromised target can
  exfiltrate it. The package states this residual risk.
- Structural shape and element counts can still reveal application state or
  volume; an authenticated package is not anonymous.
- A public capture keeps the existing completeness, DOM, accessibility and
  screenshot behavior.

## Test cases

The following are planned tests; none is executed by this documentation change.
All use local fixture applications and synthetic accounts. No production
credentials are used.

| ID       | Setup                                                                                                                                                                                                                                                    | Expected result                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LOCAL-1  | MCP tool list, CLI and a remote HTTP client probe session start/status/confirm                                                                                                                                                                           | No session tool or route is exposed outside the local loopback Studio API; no session material appears in telemetry or logs.                                                                                                                                                                                                                                                                                            |
| SSO-1    | Headed login through a local IdP redirect to the app                                                                                                                                                                                                     | Capture reaches the app; final origin is the app; package has no IdP cookie, origin, URL or OAuth/SAML material.                                                                                                                                                                                                                                                                                                        |
| SSO-2    | File contains an IdP or parent-domain cookie                                                                                                                                                                                                             | Entry is dropped and counted; if no target state remains, `session.file.empty`; if the app still redirects to the IdP, `session.sso.requires_headed_login`.                                                                                                                                                                                                                                                             |
| SSO-3    | File has only target cookies but the app still redirects to the IdP                                                                                                                                                                                      | No blueprint; `session.sso.requires_headed_login`.                                                                                                                                                                                                                                                                                                                                                                      |
| SSO-4    | IdP login POST and response contain username, password, SAMLResponse, RelayState and IdP Set-Cookie                                                                                                                                                      | IdP origin, URL, body, form field, assertion, RelayState, cookie and header are absent from evidence/package; only a dropped count remains; target capture stays valid.                                                                                                                                                                                                                                                 |
| IDB-1    | Headed app stores its auth token only in IndexedDB                                                                                                                                                                                                       | Authenticated content is captured in the same context.                                                                                                                                                                                                                                                                                                                                                                  |
| IDB-2    | File-only session for the IndexedDB app                                                                                                                                                                                                                  | Login wall; no blueprint; headed-login repair is named.                                                                                                                                                                                                                                                                                                                                                                 |
| SS-1     | Headed app stores a token in sessionStorage and navigates                                                                                                                                                                                                | Token and authenticated content survive the navigation.                                                                                                                                                                                                                                                                                                                                                                 |
| SS-2     | A file contains sessionStorage or the app needs it                                                                                                                                                                                                       | Rejected with `session.session_storage.file_unsupported` or headed repair.                                                                                                                                                                                                                                                                                                                                              |
| SCR-1    | Any authenticated headed or file run                                                                                                                                                                                                                     | No screenshot artifact; `limits` states that screenshots were withheld (or `session.screenshot` after the proposed extension).                                                                                                                                                                                                                                                                                          |
| SCR-2    | Public run without a handoff                                                                                                                                                                                                                             | Existing screenshot behavior is unchanged.                                                                                                                                                                                                                                                                                                                                                                              |
| DOM-1    | Authenticated page shows an account name, e-mail, document titles and avatar alt text                                                                                                                                                                    | None of those strings appear in the package; no DOM/accessibility text, labels, placeholders, `alt`/`title`/`aria-*`, `id`/`class`/`name`/`data-*`, `href`/`src`/`action` values, form values, inline styles, DOM/accessibility URLs or content-derived selectors; `limits` states DOM is structural-only (or `session.dom` after the proposed extension).                                                              |
| DOM-2    | Capture can only produce a text dump, not a structural projection                                                                                                                                                                                        | No DOM artifact and the text dump is not written to evidence; `limits` states DOM is withheld (or `session.dom` after the proposed extension); package remains partial.                                                                                                                                                                                                                                                 |
| A11Y-1   | Accessibility tree contains accessible names                                                                                                                                                                                                             | The raw tree is absent from the capture result and evidence; only roles, levels and hierarchy remain, or `limits` states accessibility was withheld (or the proposed session field).                                                                                                                                                                                                                                    |
| DOM-3    | Acceptance criterion needs a visible label or URL                                                                                                                                                                                                        | Criterion is `requires: "session"` or an explicit boundary; no content-derived DOM check is emitted.                                                                                                                                                                                                                                                                                                                    |
| ORG-1    | File contains a cookie for a different host                                                                                                                                                                                                              | Cookie is dropped; it is never installed; target run remains exact-origin.                                                                                                                                                                                                                                                                                                                                              |
| ORG-2    | Target redirects to a different origin after seeding                                                                                                                                                                                                     | Run fails with `session.origin.not_allowed`; no package.                                                                                                                                                                                                                                                                                                                                                                |
| ORG-3    | Target origin differs from the scenario start URL                                                                                                                                                                                                        | Rejected before browser launch with `session.origin.mismatch`.                                                                                                                                                                                                                                                                                                                                                          |
| ORG-4    | Allowlist has a wildcard, parent domain, userinfo, path, duplicate, too many entries, percent-encoded host, trailing dot, non-ASCII host not already punycode or a non-canonical default-port form                                                       | Rejected before launch with `session.origin.mismatch`; no browser starts.                                                                                                                                                                                                                                                                                                                                               |
| ORG-5    | Login traverses target -> allowed IdP -> target, and opens a popup                                                                                                                                                                                       | Every top-level hop and popup is checked; allowed flow reaches target; a disallowed hop/popup fails with `session.origin.not_allowed`; no package.                                                                                                                                                                                                                                                                      |
| ORG-6    | A capture step navigates the top-level page to the IdP or another origin                                                                                                                                                                                 | Capture aborts with `session.origin.not_allowed`; no package and no partial evidence.                                                                                                                                                                                                                                                                                                                                   |
| ORG-7    | Capture observer is configured from the handoff                                                                                                                                                                                                          | Scope is exactly `[target_origin]`; the login allowlist is absent; foreign subresources are excluded and counted.                                                                                                                                                                                                                                                                                                       |
| FILE-1   | File is a symlink, not `0600`, not a regular file, oversized or on a platform without the POSIX owner/mode check                                                                                                                                         | Rejected with the named file error; no browser starts.                                                                                                                                                                                                                                                                                                                                                                  |
| FILE-2   | Malformed JSON or unknown fields                                                                                                                                                                                                                         | Rejected with `session.file.invalid`; no browser starts.                                                                                                                                                                                                                                                                                                                                                                |
| FILE-3   | File contains only unrelated origins                                                                                                                                                                                                                     | `session.file.empty`; no browser starts.                                                                                                                                                                                                                                                                                                                                                                                |
| FILE-4   | Expired cookie alongside valid target state                                                                                                                                                                                                              | Expired entry is not installed; valid target state still runs.                                                                                                                                                                                                                                                                                                                                                          |
| AUTH-1   | Same-origin `/login` page after seeding                                                                                                                                                                                                                  | `session.auth.wall`; no capture.                                                                                                                                                                                                                                                                                                                                                                                        |
| AUTH-2   | OAuth callback query or fragment, IdP final page, or 401/403 response                                                                                                                                                                                    | `session.auth.wall`; no capture.                                                                                                                                                                                                                                                                                                                                                                                        |
| AUTH-3   | Authenticated page with an account-settings password field                                                                                                                                                                                               | Preflight does not treat the field alone as a login wall.                                                                                                                                                                                                                                                                                                                                                               |
| AUTH-4   | Preflight redirect chain includes a disallowed origin but returns to the target                                                                                                                                                                          | `session.origin.not_allowed`; no capture.                                                                                                                                                                                                                                                                                                                                                                               |
| LOGIN-1  | User confirms an authenticated page in the wrong account or tenant                                                                                                                                                                                       | Preflight verifies the app, not identity; UI warning was shown; package makes no account/tenant claim and remains partial.                                                                                                                                                                                                                                                                                              |
| SESS-1   | Headed run waits in `awaiting_user` and confirms once                                                                                                                                                                                                    | Confirm returns `202`; exactly one preflight and one capture; replay returns `session.state.invalid`; status exposes no handle, CDP endpoint or values.                                                                                                                                                                                                                                                                 |
| CSRF-1   | Cross-origin POST to start, confirm or cancel                                                                                                                                                                                                            | `403`; no browser starts, no preflight, no artifact is written and no state changes.                                                                                                                                                                                                                                                                                                                                    |
| CSRF-2   | Same-origin POST with a missing, stale or wrong CSRF token                                                                                                                                                                                               | Rejected with `403`; a correct token but wrong handle cannot act on another session.                                                                                                                                                                                                                                                                                                                                    |
| CSRF-3   | The session API receives a DNS-rebinding or non-loopback `Host` with a valid-looking `Origin`                                                                                                                                                            | Rejected before body parsing; no browser starts and no session state is disclosed.                                                                                                                                                                                                                                                                                                                                      |
| CSRF-4   | Existing mutating Studio routes after the session feature                                                                                                                                                                                                | They keep their current token/Host/Origin behavior; no session CSRF is required and no session state is exposed.                                                                                                                                                                                                                                                                                                        |
| CSRF-5   | Cross-origin page frames the Studio protected-app flow                                                                                                                                                                                                   | Framing is refused by CSP/X-Frame-Options; no start, confirm or cancel control is actionable.                                                                                                                                                                                                                                                                                                                           |
| CSRF-6   | `Origin: null`, missing Origin, `Sec-Fetch-Site: cross-site`, `text/plain` simple POST, or GET/HEAD to confirm                                                                                                                                           | `403`/`405` before state lookup; no browser, preflight, capture or state change.                                                                                                                                                                                                                                                                                                                                        |
| CSRF-7   | Studio is bound to a non-loopback interface; request `GET /api/csrf` and every `/api/web/session/*` route                                                                                                                                                | Both return `404`; no CSRF token, browser, session state or session material is exposed; existing Studio routes keep their current behavior.                                                                                                                                                                                                                                                                            |
| CSRF-8   | Same-origin loopback `GET /api/csrf`, then a session mutation with the returned token; then a cross-origin GET of the same endpoint                                                                                                                      | Same-origin GET returns `200` with `Cache-Control: no-store` and no CORS headers; a session mutation with the returned token succeeds; the cross-origin GET receives no token and no CORS permission.                                                                                                                                                                                                                   |
| UI-1     | Start screen receives a target origin and two exact allowed origins                                                                                                                                                                                      | The target and both origins are shown exactly, with the authorization and preflight warnings; no admitted value or secret reference appears; confirm, cancel and timeout controls are present and actionable only in the correct state.                                                                                                                                                                                 |
| PRE-1    | Confirm before login, or land on a same-origin login page                                                                                                                                                                                                | Preflight fails with `session.auth.wall`; headed admission does not run, no capture, browser closed.                                                                                                                                                                                                                                                                                                                    |
| CDP-1    | Headed capture after a successful preflight                                                                                                                                                                                                              | Capture uses `browser.mode: "connect"` with the Studio endpoint/target; it starts no browser and detaches without closing the Studio browser.                                                                                                                                                                                                                                                                           |
| CDP-2    | Status, logs, `scenario.json`, evidence and package are inspected after a headed capture                                                                                                                                                                 | No CDP endpoint or target ID appears in any of them, and the target page has no API that returns them. Local same-user reachability remains the documented residual risk.                                                                                                                                                                                                                                               |
| ADM-1    | Headed cookie, localStorage and sessionStorage token are present                                                                                                                                                                                         | Each admitted under a random reference; outside the disposable profile, values stay in memory and the one-run pipe; admitted values are `redacted-secret` under the existing storage contract; DOM/accessibility text withheld.                                                                                                                                                                                         |
| ADM-2    | Admission exceeds its bound or storage inspection fails                                                                                                                                                                                                  | `session.secret.admission_failed`; no capture; no partial admission bundle or value in an error.                                                                                                                                                                                                                                                                                                                        |
| ADM-3    | Inventory matrix: target host cookie, parent-domain cookie (headed), target localStorage/sessionStorage, IdP cookie, foreign localStorage, IndexedDB, CacheStorage, service worker, history/autofill, partitioned/unreported, empty and duplicate values | Only target-effective cookie values and target-origin localStorage/sessionStorage values are admitted; IdP/foreign/IDB/Cache/SW/history/autofill/unreported are excluded; empty is absent; duplicates share one ref; admitted values are `redacted-secret` under the existing storage contract; package states the scope. The file variant rejects the parent-domain cookie.                                            |
| EVID-1   | Login traverses an IdP; target callback has code/state in query and fragment; API URL has access_token                                                                                                                                                   | Package/evidence contain no IdP origin, login URL, code, state, token or SAML; query/fragment values stripped; `limits` state target-only evidence and withholding (or the proposed session fields).                                                                                                                                                                                                                    |
| EVID-2   | Foreign-origin request, redirect, script, WebSocket and console entry                                                                                                                                                                                    | Removed and counted; no origin/URL retained; a top-level foreign navigation fails with no package.                                                                                                                                                                                                                                                                                                                      |
| OAUTH-1  | Target API request succeeds with `?code=...&state=...`; callback URL also appears in Location/Referer                                                                                                                                                    | Code/state values stripped from every URL/header field; path retained; evidence/package contain no code, state, IdP origin or callback query; verifier passes.                                                                                                                                                                                                                                                          |
| OAUTH-2  | Implicit-flow callback uses `#access_token=...&id_token=...&state=...`; main frame lands on the callback                                                                                                                                                 | Preflight/capture fails with `session.auth.wall`; no package; any captured fragment is value-stripped and the verifier rejects a leftover token.                                                                                                                                                                                                                                                                        |
| COOKIE-1 | Headed login sets target host, parent-domain and IdP-only cookies                                                                                                                                                                                        | Target host and parent-domain values admitted; IdP cookie excluded; admitted values are `redacted-secret` under the existing storage contract.                                                                                                                                                                                                                                                                          |
| COOKIE-2 | File has partitioned, unknown-scope, control-character or invalid-flag cookie                                                                                                                                                                            | Entry rejected (`session.cookie.invalid`/`session.cookie.domain_unsupported`); never installed; valid target state still runs or `session.file.empty`.                                                                                                                                                                                                                                                                  |
| COOKIE-3 | `__Host-` cookie with valid host-only/`/`/secure flags and invalid parent-domain/path/secure variants; `__Secure-` with and without secure                                                                                                               | Valid entries are admitted; `HttpOnly` and `SameSite` are retained and `Secure` is derived from an HTTPS destination. Invalid entries are rejected (`session.cookie.invalid`/`session.cookie.domain_unsupported`), never installed; valid target state still runs.                                                                                                                                                      |
| COOKIE-4 | Target `https://app.test:8443`; host cookies with Path `/` and `/foo/`; a cookie with Path `/foo` (no trailing slash); a cookie with a `port` field; a cookie for `other.test:8443`; same-host request on 9443 or HTTP                                   | Host cookies admitted and seeded with a destination on the exact target origin whose path directory represents the cookie Path; Path `/foo` is rejected with `session.cookie.domain_unsupported`; `port` field rejected as unknown; other host rejected; same-host other-origin evidence dropped/counted; a top-level navigation fails when that origin is not on the allowlist; package makes no port-isolation claim. |
| PATH-1   | Headed run attempts the launch-mode one-command path                                                                                                                                                                                                     | Rejected before browser launch; an authenticated run cannot start or confirm through the one-command path.                                                                                                                                                                                                                                                                                                              |
| SEC-1    | Session cookie and localStorage token present                                                                                                                                                                                                            | Neither appears in stdout, stderr, logs, `scenario.json`, evidence or ZIP; the disposable profile is the only on-disk copy; admitted values are `value_state: "redacted-secret"` with `value_sha256: null` and no fingerprint, digest or exact length.                                                                                                                                                                  |
| SEC-2    | Error occurs while a secret is in memory                                                                                                                                                                                                                 | Error names the field/error, never the name, domain, path or value; secret channel is dropped.                                                                                                                                                                                                                                                                                                                          |
| SEC-3    | Storage evidence contains cookie names, domains, paths, keys and value lengths                                                                                                                                                                           | The existing redacted projection may retain cookie/storage names, domains, paths and keys in `surface/storage.json` and `data.storage_keys`; admitted values are `redacted-secret`; no raw value, fingerprint, value-derived digest, prefix, suffix or exact length appears; packaged scenario has no seeds/refs.                                                                                                       |
| SEC-4    | Two runs admit the same values                                                                                                                                                                                                                           | References differ and are value-independent; no digest, prefix, suffix or length appears in evidence.                                                                                                                                                                                                                                                                                                                   |
| SEC-5    | Capture child env, argv, logs, inherited descriptors and files outside the disposable profile are inspected                                                                                                                                              | No value in env, argv, logs, other inherited descriptors or files outside the disposable profile; values stay in process memory and the one-run pipe; no copy in temporary or project files; the pipe is the only value-bearing inherited descriptor, other descriptors are close-on-exec, and it is read once; the profile is the only on-disk copy.                                                                   |
| SEC-6    | Storage-state path is swapped after the check                                                                                                                                                                                                            | Open-once detects the change or reads only the verified descriptor; no replacement bytes; `session.file.permissions`.                                                                                                                                                                                                                                                                                                   |
| MUT-1    | Capture actions include a destructive click                                                                                                                                                                                                              | Requires explicit confirmation; default read-only run performs no mutation.                                                                                                                                                                                                                                                                                                                                             |
| CLEAN-1  | Cancel, timeout, preflight failure, capture failure and forced child exit                                                                                                                                                                                | Studio browser, profile, child process tree, CDP endpoint and secret channel are removed; failure is reported.                                                                                                                                                                                                                                                                                                          |
| CLEAN-2  | Two handoffs run concurrently                                                                                                                                                                                                                            | Each has a separate profile, handle and secret channel; no cross-read.                                                                                                                                                                                                                                                                                                                                                  |
| PKG-1    | Download and unzip an authenticated blueprint                                                                                                                                                                                                            | No storage-state file, cookie value, token, profile path, session handle, CDP endpoint, target ID, account identity, IdP origin, allowlist, OAuth/SAML material or secret reference.                                                                                                                                                                                                                                    |
| PKG-2    | Package fixture deliberately leaves an IdP origin or OAuth parameter                                                                                                                                                                                     | Verifier fails with `session.evidence.unsafe`; no package is published.                                                                                                                                                                                                                                                                                                                                                 |
| PKG-3    | Package produced by the current compiler, with only `limits` and no `session` object                                                                                                                                                                     | Package verifier accepts it; `limits` state source, target origin, verification result, screenshot/DOM/accessibility and evidence-scope facts; no session material.                                                                                                                                                                                                                                                     |
| ACC-1    | Acceptance check requires the session, or carries an unknown `requires` value                                                                                                                                                                            | The acceptance schema accepts an optional `requires: "session"` field; the runner returns `skipped` with reason `requires:session`; an unknown `requires` value is refused; package not `complete`.                                                                                                                                                                                                                     |
| PUB-1    | Ordinary public capture                                                                                                                                                                                                                                  | No regression in storage, screenshot or existing gate behavior.                                                                                                                                                                                                                                                                                                                                                         |

## Non-goals

- No normal-profile import, browser-extension export, arbitrary CDP attach,
  user-supplied CDP endpoint or target, or raw `Cookie` header paste. The only
  allowed attachment is the Studio-issued local endpoint for the current
  session.
- No use of the existing one-command launch path as the headed-session
  mechanism; it remains the public-capture path.
- No persistent REA session profile, resume, refresh-token storage or encrypted
  session vault.
- No SSO through a storage-state file.
- No sessionStorage, IndexedDB, CacheStorage or service-worker seeding from a
  file.
- No screenshot for an authenticated run, including an opt-in flag.
- No identity-provider/OAuth/SAML evidence or login allowlist in the package.
- No login allowlist as capture scope; the observer is target-only.
- No partitioned (CHIPS) cookie admission or complete unenumerated-store
  redaction.
- No captcha solving, MFA automation, credential filling or login automation.
- No remote/cloud session service and no MCP tool for session handoff.
- No change to public captures, proof ceilings or redaction rules outside the
  session-specific additions.
- No production session in acceptance or rebuild inputs; use a fixture or test
  account.

## Open decisions

These are not requirements in this specification. Each needs evidence from the
security review, an existing contract, or a separate decision record before it
can become one.

- **Transport security.** Whether a non-loopback `http` origin is rejected.
  This specification requires canonical `http`/`https` origins and exact scheme
  matching, but does not mandate HTTPS.
- **Storage evidence projection.** How much redacted storage metadata the
  package carries. The existing browser-scenario contract retains redacted
  cookie/storage names, scopes, flags and value fingerprints for non-admitted
  values; admitted session values are `redacted-secret` with no fingerprint.
  Counts-only storage is not an established requirement.
- **Download, file chooser and external protocol behavior.** The existing
  browser contract sets `acceptDownloads: false`; broader denial or fail-closed
  behavior for file chooser and external protocol launches is not established.
- **CDP transport hardening.** The endpoint remains local-only, ephemeral,
  owned-target-bound and undisclosed. Whether web-content reachability requires
  a capability-gated transport is an open design question, not a requirement.

## Deferred decisions

These are intentionally outside v1; they need their own specification and
decision record:

- An opt-in screenshot flow using a synthetic account and verified redaction.
- A new origin-scoped state format that can represent SSO or parent-domain
  cookies without loss.
- IndexedDB, CacheStorage or service-worker seeding from a file.
- An encrypted, user-controlled session store with explicit retention.
- Partitioned (CHIPS) cookie admission and a session format that can represent
  it.
- A browser-extension export flow with a narrower permission model than a
  profile import.

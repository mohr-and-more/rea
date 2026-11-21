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

## Scope decisions

These decisions are resolved before the mechanism. They are requirements, not
open questions.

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
  remains on the target origin.
- A storage-state run that reaches a login page fails with
  `session.sso.requires_headed_login`; it does not fall back to a partial
  session.
- The package never contains identity-provider cookies or account identity.

### IndexedDB, sessionStorage and service workers

**Decision:** Headed login preserves the complete browser context, including
sessionStorage, IndexedDB, CacheStorage and service-worker registrations,
because capture runs in the same context in which the user signed in. The
storage-state file supports cookies and localStorage only.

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
that ambiguity. The package records `screenshot: withheld` and never claims
visual evidence for the protected surface.

Public, session-free captures keep the existing screenshot behavior. An opt-in
for protected screenshots requires a separate decision record and a synthetic
account or fixture; it is not a future flag hidden in this feature.

## Outcome

A local user can select **Geschützte App aufnehmen**, choose a headed login or a
local storage-state file, pass the authentication preflight, and capture the
authenticated application. The resulting blueprint contains redacted
observations and explicit session limits. It contains no cookie, token, storage
value, storage-state file or session handle, and it does not claim a screenshot
it did not produce.

## User flows

### Headed login

1. The user enters the target URL, selects **Im Browser anmelden**, reviews the
   target origin and confirms that they are authorized to capture it.
2. Studio launches Chromium with a new temporary profile, visible, with no
   extensions, sync, password manager or user profile. It shows the target
   origin in the Studio window.
3. The user signs in, including SSO or MFA if the application requires it.
4. The user selects **Anmeldung abgeschlossen**. A timeout or **Abbrechen**
   closes the browser and discards the session.
5. Studio verifies the final origin and login state. It then runs the ordinary
   capture actions in the same context, so sessionStorage, IndexedDB,
   CacheStorage and service workers remain available.
6. Studio closes the context and removes the profile. The session is never
   exported, and no screenshot is taken.

REA must not capture before the user confirms. If the final page is still a
login page or an identity-provider page, the run fails closed.

### Storage-state file

1. The user selects **Storage-State-Datei** and enters the absolute path of a
   local Playwright storage-state file. The file is read directly by the local
   Studio server; it is not uploaded through the browser and its contents are
   never rendered in the page.
2. Studio validates ownership, permissions, size and shape, and filters the file
   to the exact target origin. Unrelated cookies and origins are dropped and
   counted, never installed.
3. Converted values become secret references. The scenario file stores only the
   references; the capture process receives the values through a one-run secret
   channel.
4. Studio seeds the capture browser and verifies authentication. If the target
   needs SSO, sessionStorage, IndexedDB, CacheStorage or service workers, the
   run fails with a headed-login repair.
5. Capture runs headless with no screenshot. The profile and secret channel are
   destroyed afterward.

## Session handoff contract

The Studio API accepts one handoff object alongside the existing web capture
request. It is a local-only contract; it is not exposed through MCP or a remote
service.

### Common fields

| Field          | Type   | Rule                                                                                                                       |
| -------------- | ------ | -------------------------------------------------------------------------------------------------------------------------- |
| `source`       | enum   | `headed_login` or `storage_state_file`.                                                                                     |
| `target_origin`| string | Exact `scheme://host[:port]`; no path, query, fragment or userinfo. Must equal the scenario start URL's origin.              |
| `allowed_origins` | array | Exact origins only; includes `target_origin`; no wildcards; at most 10. Headed login may add identity-provider origins used to sign in; capture remains on `target_origin`. For a file, exactly `[target_origin]`. |
| `screenshot`   | string | Fixed `none`. A caller cannot request a screenshot for an authenticated run.                                               |
| `redaction`    | string | Fixed `session_values`. Every admitted session value is treated as a declared secret.                                      |
| `persistence`  | string | Fixed `none`. The session is valid for one run and is never resumed or stored.                                             |

### Source-specific fields

| Field              | Source              | Rule                                                                                                  |
| ------------------ | ------------------- | ----------------------------------------------------------------------------------------------------- |
| `completion`       | `headed_login`      | Fixed `user_confirmed`; capture starts only after the user selects the confirmation.                   |
| `login_timeout_ms` | `headed_login`      | Default 300,000; minimum 1,000; maximum 900,000. Timeout aborts and cleans up.                         |
| `format`           | `storage_state_file`| Fixed `playwright-storage-state-v1`.                                                                   |
| `file_path`        | `storage_state_file`| Absolute path to a regular file, owned by the current user, mode `0600`, no symlink, at most 512 KiB. |

### Examples

Headed login:

```json
{
  "source": "headed_login",
  "target_origin": "https://app.example.test",
  "allowed_origins": [
    "https://app.example.test",
    "https://idp.example.test"
  ],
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
- an authentication result with `verified`, `final_origin`, the check kind and
  the limitations;
- the ordinary capture result, with session limits and no session material.

It never returns cookies, storage values, the storage-state file, a browser
profile path, a CDP endpoint or an account identity.

### Lifecycle

```text
created -> validated -> browser_started -> awaiting_user -> verified -> capturing -> closed
                                   \-> seeded ------------------------/          \-> failed -> closed
```

`validated` checks the target origin, allowed origins, source-specific fields
and file admission. `verified` requires a successful authentication preflight.
Every terminal path closes the browser, removes the temporary profile, drops the
secret channel and invalidates the handle. A handle is never reused across runs.

### Cookie and storage admission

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
  leading dot, a parent domain, a different host or an identity-provider domain
  is rejected for that cookie and counted.
- `secure` is required for an HTTPS target. `HttpOnly` and `SameSite` are
  preserved, never weakened. Expired cookies are rejected. `__Host-` and
  `__Secure-` names must keep their required flags.
- The cookie is mapped to a destination under the target origin and its path.
  A cookie whose Domain/Path scope cannot be represented losslessly is rejected
  with `session.cookie.domain_unsupported`.
- Expiry is checked but not retained: the run is one session, so a persistent
  cookie becomes a run-scoped cookie. This is a stated limitation, not a claim
  that the original persistence survives.
- Only localStorage blocks whose origin equals the target are admitted; other
  origins are dropped and counted. If no target state remains, the run fails
  with `session.file.empty`.

Limits: at most 300 cookies and 256 KiB of cookie bytes; at most 10,000
localStorage entries and 4 MiB of localStorage; at most 1 MiB for one name plus
value; at most 512 KiB for the file. Exceeding a limit fails closed with
`session.file.too_large` or `session.file.invalid`.

### Secret handoff

- Every admitted cookie value and localStorage value becomes a secret
  reference; no value is written into `scenario.json`.
- The capture process receives the values for one run only. If the existing
  environment-variable resolver is used, it is a per-run child environment, never
  a mutation of the Studio process environment and never `.env`.
- Values are redacted from captured text, URLs, headers and bodies. Storage
  fingerprints become `redacted-secret`; no raw-value digest is published for an
  admitted session value.
- The secret channel is dropped before the result is returned. Errors name the
  missing or invalid field, never its value.

### Authentication preflight

Before any blueprint action, Studio performs a read-only navigation to the
target URL with the session installed:

- The final URL must be exactly `target_origin`. The allowlist governs login
  navigation, not capture scope.
- It must not match a login path or an OAuth query. Login-path and OAuth-query
  detection covers same-origin pages, not only cross-origin redirects.
- The response must not be an explicit authentication failure (401 or 403), and
  the page must not be a login wall. A visible login form on a protected page is
  treated as a failure even if the URL looks like the application; false
  positives fail closed.
- A password field alone is not enough to declare a login wall, because account
  settings pages contain one. The preflight combines URL, redirect, response and
  form markers, and the user confirmation applies only to headed login.
- If authentication cannot be verified, the run fails with
  `session.auth.wall` or `session.auth.requires_headed_login`. It does not
  capture a login page as if it were the application.

### Error contract

Cookie admission may reject individual entries and report the named code while
the run proceeds with remaining target state. A run fails when no target state
remains or authentication cannot be verified.

| Code                                      | Meaning                                                                 |
| ----------------------------------------- | ----------------------------------------------------------------------- |
| `session.source.invalid`                  | Unknown source or invalid source-specific field.                       |
| `session.origin.mismatch`                 | Target is not the start URL's origin, or an allowed origin is not exact.|
| `session.origin.not_allowed`              | The final URL left the target origin.                                   |
| `session.sso.requires_headed_login`       | A file-based session reaches an SSO/login boundary.                     |
| `session.auth.requires_headed_login`      | Authentication needs state a file cannot carry (including IDB/SW).      |
| `session.session_storage.file_unsupported`| A file carries sessionStorage, or the app requires it.                  |
| `session.storage.file_unsupported`        | A file carries IndexedDB, CacheStorage or service-worker state.         |
| `session.cookie.domain_unsupported`       | A cookie entry has a parent-domain or otherwise non-lossless scope; it is not installed. |
| `session.cookie.expired`                  | A cookie entry is expired and is not installed.                         |
| `session.file.empty`                      | No target cookie or target localStorage entry remains after filtering.  |
| `session.file.invalid`                    | Malformed, unknown-shape, wrong-format or unreadable file.              |
| `session.file.permissions`                | File is not owned by the user, not mode `0600`, or is a symlink.       |
| `session.file.too_large`                  | File or a storage limit is exceeded.                                    |
| `session.auth.wall`                       | Final page is a login wall or explicit authentication failure.          |
| `session.expired`                         | Login window timed out or the run outlived its one-run session.         |
| `session.cancelled`                       | User cancelled the handoff.                                             |
| `session.cleanup.failed`                  | A resource could not be removed; the result must not claim success.     |
| `session.capture.failed`                  | The ordinary capture failed after authentication.                       |

## Requirements

- **R1.** Studio MUST offer exactly the two sources in this specification. It
  MUST NOT read the user's normal browser profile, attach to an arbitrary CDP
  endpoint, accept a raw `Cookie` header or reuse a previous REA session.
- **R2.** Headed login MUST use a new temporary profile, remain visible while the
  user signs in, require explicit confirmation, and capture in the same context.
- **R3.** Storage-state import MUST read a local path directly on the Studio
  server, use the strict admitted subset, and never upload or render values.
- **R4.** The captured target MUST be exactly the scenario start URL's origin.
  Allowed origins MUST be explicit and bounded; they govern login navigation,
  not capture scope. Wildcards and parent domains are not accepted.
- **R5.** Session state MUST last one run and MUST NOT be written to durable
  storage. The headed browser's owner-only temporary profile is the only
  on-disk copy REA creates; it MUST be removed on success, failure, timeout and
  cancellation, and the secret channel is destroyed with it. The user-supplied
  storage-state file remains the user's read-only input and is never copied.
- **R6.** Session values MUST become secret references; the scenario file MUST
  contain no values; logs, errors, evidence and the package MUST contain none.
- **R7.** SSO MUST use headed login only. A file-based SSO attempt MUST fail
  before a blueprint is produced.
- **R8.** Headed login MUST preserve sessionStorage, IndexedDB, CacheStorage and
  service workers in the capture context. Storage-state import MUST NOT claim
  those stores.
- **R9.** Every authenticated run MUST produce no screenshot. Public runs MUST
  retain the existing screenshot policy.
- **R10.** Authentication MUST be verified before capture, including same-origin
  login paths and explicit authentication failures. Unverified runs MUST fail
  closed.
- **R11.** The package MUST record the session source, target origin,
  verification result and limitations, but no session material or account
  identity.
- **R12.** Acceptance checks that require the session MUST be marked
  `requires: session`, skipped, and unable to make the package complete.
- **R13.** The UI MUST show the target origin and the authorization warning,
  MUST not display values, and MUST offer cancellation and timeout.
- **R14.** The handoff MUST be local-only, MUST NOT be exposed through MCP or a
  remote API, and MUST NOT write session material to telemetry.
- **R15.** A run MUST clean up its browser process, profile, temporary files and
  secret channel; cleanup failure MUST be reported, not hidden.
- **R16.** A public run MUST behave exactly as before; this feature is inactive
  unless a handoff is selected.

## Threat model

### Assets and trust boundaries

Assets: session cookies and tokens; account data and personal data visible in
the application; the user's other accounts; the local filesystem; blueprint
consumers who receive the package.

Trust boundaries:

1. The local Studio page and its local server.
2. The Studio server and the capture child process.
3. The capture browser and the target application or identity provider.
4. The finished package and a later rebuild or acceptance consumer.

### Threats and mitigations

| ID  | Threat                                                              | Impact                                      | Mitigation                                                                                                   | Residual risk                                                        |
| --- | ------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| T1  | Reading the everyday browser profile or attaching to an arbitrary CDP target | Broad account compromise; unrelated cookies | Only the two handoff sources; owned temporary profile; no profile import or CDP attach.                      | A user can still export a file from another browser deliberately.    |
| T2  | Session file stolen from disk or logs                               | Account takeover                              | Path-only input, `0600`, regular file, no symlink, size cap; no upload, no copy, no logs; delete profile.     | Same-user malware can read the user's input file.                    |
| T3  | Token appears in a scenario, DOM, header, URL, error or package     | Credential leak                                | Secret refs only; redaction of declared values; `redacted-secret` fingerprints; no screenshot.               | A target can reflect a secret in an unforeseen encoding; tests cover common spellings.|
| T4  | Cross-origin cookie injection or redirect to an attacker            | Credential sent to the wrong host             | Exact target and allowed origins; host-only file cookies; final-origin check; drop unrelated entries.        | The target itself can redirect after authentication; allowed origins must be reviewed.|
| T5  | SSO or parent-domain cookies are approximated by a file             | Session looks valid but is incomplete         | SSO is headed-only; parent-domain cookies rejected; auth preflight fails closed.                              | A headed user can still log into the wrong account.                   |
| T6  | Storage-state file lacks sessionStorage/IndexedDB, yet capture is called authenticated | False blueprint claim                     | File contract admits only cookies and localStorage; auth preflight; `requires_headed_login` repair.          | An app may have undiscovered state; the final page check is the backstop.|
| T7  | Screenshot exposes account data or PII                              | Privacy breach in a shared package            | No screenshot for any authenticated run; no override; package records the limitation.                        | DOM/accessibility evidence can still contain personal data; redaction is required.|
| T8  | Login page is captured as the application                          | Blueprint describes the wrong surface         | Same-origin login-path/OAuth/form checks, HTTP auth-failure checks, explicit user confirmation.                | Heuristic false positives are possible; fail-closed is preferred.    |
| T9  | Capture mutates or deletes account data                            | Data loss or side effects                     | Read-only preflight; capture actions are explicit; destructive actions require separate confirmation.         | A user-approved action can still be destructive.                      |
| T10 | Malicious or oversized storage-state file                          | Crash, path escape, unwanted state            | Strict parser, no code execution, size/count limits, no symlinks, owner/mode checks, exact origin filter.      | A crafted value may exploit a target application, not REA's parser.   |
| T11 | Profile or process survives cancellation                           | Session persists on the machine               | Owned temp profile, child process tree, cleanup lease, timeout, explicit cleanup error.                       | OS kill or power loss can leave a directory; a later cleanup sweep is still needed.|
| T12 | Package or acceptance claims more than the session proved          | False confidence in a rebuild                 | Session limits; `requires: session`; skipped checks; test fixture guidance; no session in package.            | A consumer can ignore the limitation and treat a partial package as complete.|
| T13 | Same-user process, compromised host or root reads memory/files     | Full session compromise                       | One-run lifetime, no disk, least authority, no normal profile.                                                | Out of scope; cannot be prevented by REA.                             |

### Security boundaries

The implementation MUST enforce all of the following:

- Local-only operation; no network exposure of the session handoff, no MCP tool,
  no cloud upload and no telemetry.
- Explicit user authorization before the browser starts; the target origin is
  visible in the Studio UI.
- Exact origins and a bounded allowlist; no `*`, no parent-domain cookie import,
  no arbitrary redirect following with credentials.
- A new temporary browser profile with owner-only permissions; no extensions,
  sync, password manager or existing profile; removal after the run. This
  disposable profile is the only on-disk session copy REA creates; the
  user-supplied input file is read-only and is not copied. There is no durable
  session store.
- Cookie flags preserved; `Secure` required for HTTPS; expired cookies rejected;
  no `__Host-`/`__Secure-` weakening.
- Session values only as secret references; no values in `scenario.json`,
  `.env`, logs, errors, evidence, screenshots or the package.
- No screenshot for an authenticated run.
- Authentication preflight and fail-closed handling of login pages, OAuth
  queries, 401/403 responses and ambiguous page states.
- One run per handoff; no resume, no refresh, no silent retry with a stale
  session.
- Read-only by default; mutating actions require explicit user intent.
- Cleanup on every terminal path; cleanup failure is visible and prevents a
  success claim.
- No claim of `complete` for an acceptance check that requires a session.

## Blueprint and acceptance behavior

The package records a bounded session block:

```json
{
  "session": {
    "source": "headed_login",
    "target_origin": "https://app.example.test",
    "authentication": "verified",
    "screenshot": "withheld",
    "limits": ["session:not-packaged", "screenshot:withheld"]
  }
}
```

The exact schema belongs to implementation; the invariants do not: no cookie,
storage value, account identity, session handle, profile path or storage-state
file may appear.

Consequences for the blueprint:

- Claims about the protected surface are `observed` only for this run and carry
  the session limitation.
- The completeness report and gate record the withheld screenshot. The package
  must not claim visual evidence it does not have.
- Acceptance criteria that need the authenticated session are marked
  `requires: session`, are skipped with a reason, and cannot make the package
  `complete`.
- Rebuild and acceptance guidance uses a local fixture or a dedicated test
  account supplied outside the package. The production session is not a
  reproducible input.
- A public capture keeps the existing completeness and screenshot behavior.

## Test cases

The following are planned tests; none is executed by this documentation change.
All use local fixture applications and synthetic accounts. No production
credentials are used.

| ID        | Setup                                                                 | Expected result                                                                 |
| --------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| SSO-1     | Headed login through a local IdP redirect to the app                  | Capture reaches the app; final origin is the app; no IdP cookie in the package. |
| SSO-2     | File contains an IdP or parent-domain cookie                          | Entry is dropped and counted; if no target state remains, `session.file.empty`; if the app still redirects to the IdP, `session.sso.requires_headed_login`. |
| SSO-3     | File has only target cookies but the app still redirects to the IdP   | No blueprint; `session.sso.requires_headed_login`.                              |
| IDB-1     | Headed app stores its auth token only in IndexedDB                    | Authenticated content is captured in the same context.                          |
| IDB-2     | File-only session for the IndexedDB app                               | Login wall; no blueprint; headed-login repair is named.                         |
| SS-1      | Headed app stores a token in sessionStorage and navigates             | Token and authenticated content survive the navigation.                         |
| SS-2      | A file contains sessionStorage or the app needs it                    | Rejected with `session.session_storage.file_unsupported` or headed repair.       |
| SCR-1     | Any authenticated headed or file run                                  | No screenshot artifact; package says `screenshot: withheld`.                    |
| SCR-2     | Public run without a handoff                                          | Existing screenshot behavior is unchanged.                                      |
| ORG-1     | File contains a cookie for a different host                           | Cookie is dropped; it is never installed; target run remains exact-origin.       |
| ORG-2     | Target redirects to a different origin after seeding                  | Run fails with `session.origin.not_allowed`; no package.                        |
| ORG-3     | Target origin differs from the scenario start URL                     | Rejected before browser launch with `session.origin.mismatch`.                  |
| FILE-1    | File is a symlink, not `0600`, not a regular file or oversized        | Rejected with the named file error; no browser starts.                          |
| FILE-2    | Malformed JSON or unknown fields                                      | Rejected with `session.file.invalid`; no browser starts.                        |
| FILE-3    | File contains only unrelated origins                                  | `session.file.empty`; no browser starts.                                        |
| FILE-4    | Expired cookie alongside valid target state                           | Expired entry is not installed; valid target state still runs.                  |
| AUTH-1    | Same-origin `/login` page after seeding                               | `session.auth.wall`; no capture.                                                |
| AUTH-2    | OAuth callback query or 401/403 response                              | `session.auth.wall`; no capture.                                                |
| AUTH-3    | Authenticated page with an account-settings password field            | Preflight does not treat the field alone as a login wall.                        |
| SEC-1     | Session cookie and localStorage token present                         | Neither appears in stdout, stderr, logs, `scenario.json`, evidence or ZIP; fingerprints say `redacted-secret`. |
| SEC-2     | Error occurs while a secret is in memory                              | Error names the field/error, never the value; secret channel is dropped.         |
| MUT-1     | Capture actions include a destructive click                           | Requires explicit confirmation; default read-only run performs no mutation.      |
| CLEAN-1   | Cancel, timeout, capture failure and forced child exit                | Profile, child process tree and secret channel are removed; failure is reported. |
| CLEAN-2   | Two handoffs run concurrently                                         | Each has a separate profile, handle and secret channel; no cross-read.           |
| PKG-1     | Download and unzip an authenticated blueprint                         | No storage-state file, cookie value, token, profile path or account identity.    |
| ACC-1     | Acceptance check requires the session                              | Marked `requires: session`, skipped, package not `complete`.                    |
| PUB-1     | Ordinary public capture                                               | No regression in storage, screenshot or existing gate behavior.                 |

## Non-goals

- No normal-profile import, browser-extension export, arbitrary CDP attach or
  raw `Cookie` header paste.
- No persistent REA session profile, resume, refresh-token storage or encrypted
  session vault.
- No SSO through a storage-state file.
- No sessionStorage, IndexedDB, CacheStorage or service-worker seeding from a
  file.
- No screenshot for an authenticated run, including an opt-in flag.
- No captcha solving, MFA automation, credential filling or login automation.
- No remote/cloud session service and no MCP tool for session handoff.
- No change to public captures, proof ceilings or redaction rules outside the
  session-specific additions.
- No production session in acceptance or rebuild inputs; use a fixture or test
  account.

## Deferred decisions

These are intentionally outside v1; they need their own specification and
decision record:

- An opt-in screenshot flow using a synthetic account and verified redaction.
- A new origin-scoped state format that can represent SSO or parent-domain
  cookies without loss.
- IndexedDB, CacheStorage or service-worker seeding from a file.
- An encrypted, user-controlled session store with explicit retention.
- A browser-extension export flow with a narrower permission model than a
  profile import.

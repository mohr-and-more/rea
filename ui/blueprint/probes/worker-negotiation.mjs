/**
 * Live probe for the Worker content negotiation (plan task 6).
 *
 * The package may ship a `worker.mjs` and a `wrangler.toml`, but a static HTML
 * capture does not prove what the Worker answers. This probe asks the live
 * origin the same questions the source contract describes and records status,
 * content type, `Vary`, `Link`, ETag, body hash and redirect for every request.
 *
 * It sends no cookies and no authorization header. A redirect is followed but
 * recorded (`redirected`, `final_url`); a body is bounded to 64 KiB. A failed
 * request becomes a named `error` on its check, not a skipped check, so a
 * timeout keeps the O1 gap instead of silently closing it.
 */

import { createHash } from "node:crypto";

export const WORKER_PROBE_SCHEMA = "rea.worker-negotiation";
export const WORKER_PROBE_SCHEMA_VERSION = 1;
export const MAX_PROBE_BODY = 64 * 1024;

const CHECKS = [
  {
    id: "markdown-get",
    method: "GET",
    path: "/",
    accept: "text/markdown",
  },
  {
    id: "markdown-head",
    method: "HEAD",
    path: "/",
    accept: "text/markdown",
  },
  {
    id: "html-get",
    method: "GET",
    path: "/",
    accept: "text/html",
  },
  {
    id: "html-q",
    method: "GET",
    path: "/",
    accept: "text/html, text/markdown;q=0.9",
  },
  {
    id: "wildcard",
    method: "GET",
    path: "/",
    accept: "*/*",
  },
  {
    id: "not-modified",
    method: "GET",
    path: "/",
    accept: "text/markdown",
    conditional: true,
  },
  {
    id: "range",
    method: "GET",
    path: "/",
    accept: "text/markdown",
    range: "bytes=0-99",
  },
  {
    id: "html-fallback",
    method: "GET",
    path: "/index.html",
    accept: "text/html",
  },
];

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function header(response, name) {
  return response.headers.get(name) || "";
}

function hasAcceptVary(vary) {
  return String(vary || "")
    .toLowerCase()
    .split(/\s*,\s*/)
    .some((value) => value === "accept" || value === "*");
}

function hasAlternateLink(link, path) {
  const text = String(link || "");
  return (
    text.includes('rel="alternate"') &&
    (text.includes(`<${path}>`) || text.includes(path))
  );
}

async function perform(fetchImpl, origin, definition, timeoutMs, etag) {
  const url = new URL(definition.path, origin);
  const headers = { accept: definition.accept };
  if (definition.conditional && etag) headers["if-none-match"] = etag;
  if (definition.range) headers.range = definition.range;
  try {
    const response = await fetchImpl(url, {
      method: definition.method,
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body =
      definition.method === "HEAD"
        ? Buffer.alloc(0)
        : Buffer.from(await response.arrayBuffer()).subarray(0, MAX_PROBE_BODY);
    return {
      status: response.status,
      contentType: header(response, "content-type"),
      vary: header(response, "vary"),
      link: header(response, "link"),
      etag: header(response, "etag"),
      contentRange: header(response, "content-range"),
      bodySha256: sha256(body),
      bytes: body.length,
      redirected: response.redirected === true,
      finalUrl: response.url || url.href,
    };
  } catch (error) {
    return {
      status: null,
      contentType: "",
      vary: "",
      link: "",
      etag: "",
      contentRange: "",
      bodySha256: null,
      bytes: 0,
      redirected: false,
      finalUrl: url.href,
      error:
        error?.name === "TimeoutError" || error?.code === "ETIMEDOUT"
          ? "timeout"
          : String(error?.message || error),
    };
  }
}

function evaluate(definition, result) {
  if (result.error) return false;
  const contentType = String(result.contentType || "").toLowerCase();
  if (definition.id === "markdown-get") {
    return (
      result.status === 200 &&
      contentType.startsWith("text/markdown") &&
      hasAcceptVary(result.vary) &&
      hasAlternateLink(result.link, "/index.md")
    );
  }
  if (definition.id === "markdown-head") {
    return (
      result.status === 200 &&
      contentType.startsWith("text/markdown") &&
      result.bytes === 0
    );
  }
  if (definition.id === "html-get" || definition.id === "html-q") {
    return result.status === 200 && contentType.startsWith("text/html");
  }
  if (definition.id === "wildcard") {
    return result.status === 200 && contentType.startsWith("text/html");
  }
  if (definition.id === "not-modified") {
    return (
      result.status === 304 &&
      (contentType === "" || contentType.startsWith("text/markdown"))
    );
  }
  if (definition.id === "range") {
    return (
      (result.status === 200 || result.status === 206) &&
      contentType.startsWith("text/markdown") &&
      (result.status !== 200 || !result.contentRange)
    );
  }
  if (definition.id === "html-fallback") {
    return result.status === 200 && contentType.startsWith("text/html");
  }
  return false;
}

/**
 * Runs the negotiation probe and returns one record per check.
 *
 * `origin` is the live origin, not a package path. The caller records the
 * returned object once and rebuilds from that file, so two package builds over
 * the same evidence stay byte-identical.
 */
export async function probeWorkerNegotiation({
  origin,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
  fallbackPath = "/index.html",
} = {}) {
  if (typeof origin !== "string" || !origin.trim()) {
    throw new Error("probeWorkerNegotiation needs an origin");
  }
  let base;
  try {
    base = new URL(origin);
  } catch {
    throw new Error(`probeWorkerNegotiation got an invalid origin ${origin}`);
  }
  if (!/^https?:$/.test(base.protocol)) {
    throw new Error("probeWorkerNegotiation only supports http(s) origins");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("probeWorkerNegotiation needs a fetch implementation");
  }

  // Check 0 acquires the ETag used by the conditional request. It is not a
  // ledger check: its only job is to avoid hard-coding a live value.
  const acquisition = await perform(
    fetchImpl,
    base.origin,
    CHECKS[0],
    timeoutMs,
    null,
  );
  const etag = acquisition.etag || null;

  const checks = [];
  for (const definition of CHECKS) {
    const result = await perform(
      fetchImpl,
      base.origin,
      definition.id === "html-fallback"
        ? { ...definition, path: fallbackPath }
        : definition,
      timeoutMs,
      etag,
    );
    checks.push({
      ...definition,
      ...result,
      ...(definition.id === "html-fallback" ? { path: fallbackPath } : {}),
      ok: evaluate(
        definition.id === "html-fallback"
          ? { ...definition, path: fallbackPath }
          : definition,
        result,
      ),
    });
  }

  const missing = checks.filter((check) => !check.ok).map((check) => check.id);
  return {
    schema: WORKER_PROBE_SCHEMA,
    schema_version: WORKER_PROBE_SCHEMA_VERSION,
    origin: base.origin,
    probed_at: new Date().toISOString(),
    etag,
    etag_status: acquisition.status,
    fallback_path: fallbackPath,
    checks,
    complete: checks.length === CHECKS.length && missing.length === 0,
    missing,
  };
}

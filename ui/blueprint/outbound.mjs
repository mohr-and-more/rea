/**
 * Outbound service calls in the packaged source.
 *
 * A captured request proves that the page talked to an origin; it does not say
 * which line of the shipped source issued it. Without that link an observed
 * third-party call (an API, a WebSocket, a beacon) stays an open question even
 * when the source is in the package. These helpers extract literal call targets
 * statically and match them to the recorded transactions, so the blueprint can
 * name the source location and the service instead of guessing.
 *
 * Only literal targets are extracted. A URL assembled at runtime stays an
 * explicit unknown; inventing a target would be worse than reporting the gap.
 */

const MAX_CALLS = 500;
const DEFAULT_METHOD = "GET";

/** 1-based line for a source offset. */
function lineAt(source, index) {
  let line = 1;
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (source[cursor] === "\n") line += 1;
  }
  return line;
}

/** The call's argument list, ending at its own closing parenthesis. */
function argumentText(source, index) {
  const open = source.indexOf("(", index);
  if (open < 0) return "";
  let depth = 0;
  let quote = null;
  for (let cursor = open; cursor < source.length; cursor += 1) {
    const character = source[cursor];
    if (quote) {
      if (character === "\\") {
        cursor += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(open, cursor + 1);
    }
  }
  return source.slice(open, open + 600);
}

/** The HTTP method named in this call's own argument list, if any. */
function methodNear(source, index) {
  const tail = argumentText(source, index);
  const match = tail.match(/\bmethod\s*:\s*["'`]([A-Za-z]+)["'`]/);
  return match ? match[1].toUpperCase() : DEFAULT_METHOD;
}

function pushCall({ calls, seen, rel, source, match, kind, method, url }) {
  const target = String(url || "").trim();
  if (!target) return;
  const line = lineAt(source, match.index ?? 0);
  const key = `${kind}:${method}:${target}:${line}`;
  if (seen.has(key) || calls.length >= MAX_CALLS) return;
  seen.add(key);
  calls.push({ kind, method, url: target, file: rel, line });
}

/** Literal outbound calls in one source file, in source order. */
export function extractOutboundCalls(rel, source) {
  const text = String(source || "");
  const calls = [];
  const seen = new Set();
  const base = { calls, seen, rel, source: text };

  for (const match of text.matchAll(/\bfetch\s*\(\s*(["'`])([^"'`\r\n]+)\1/g)) {
    pushCall({
      ...base,
      match,
      kind: "fetch",
      method: methodNear(text, match.index ?? 0),
      url: match[2],
    });
  }
  for (const match of text.matchAll(
    /\bfetch\s*\(\s*new\s+URL\s*\(\s*(["'`])([^"'`\r\n]+)\1\s*,\s*import\.meta\.url\s*\)/g,
  )) {
    pushCall({
      ...base,
      match,
      kind: "fetch",
      method: methodNear(text, match.index ?? 0),
      url: match[2],
    });
  }
  for (const match of text.matchAll(
    /\b(?:axios|client|api|http)\.(get|post|put|patch|delete)\s*\(\s*(["'`])([^"'`\r\n]+)\2/gi,
  )) {
    pushCall({
      ...base,
      match,
      kind: "http-client",
      method: match[1].toUpperCase(),
      url: match[3],
    });
  }
  for (const match of text.matchAll(
    /\.open\s*\(\s*(["'`])([A-Za-z]+)\1\s*,\s*(["'`])([^"'`\r\n]+)\3/g,
  )) {
    pushCall({
      ...base,
      match,
      kind: "xhr",
      method: match[2].toUpperCase(),
      url: match[4],
    });
  }
  for (const match of text.matchAll(
    /\bnew\s+WebSocket\s*\(\s*(["'`])([^"'`\r\n]+)\1/g,
  )) {
    pushCall({
      ...base,
      match,
      kind: "websocket",
      method: DEFAULT_METHOD,
      url: match[2],
    });
  }
  for (const match of text.matchAll(
    /\bnew\s+EventSource\s*\(\s*(["'`])([^"'`\r\n]+)\1/g,
  )) {
    pushCall({
      ...base,
      match,
      kind: "eventsource",
      method: DEFAULT_METHOD,
      url: match[2],
    });
  }
  for (const match of text.matchAll(
    /\bsendBeacon\s*\(\s*(["'`])([^"'`\r\n]+)\1/g,
  )) {
    pushCall({
      ...base,
      match,
      kind: "beacon",
      method: "POST",
      url: match[2],
    });
  }

  return calls.sort((left, right) => left.line - right.line);
}

function pathOf(value) {
  try {
    return new URL(value).pathname;
  } catch {
    return String(value || "").split(/[?#]/)[0];
  }
}

function hostOf(value) {
  try {
    return new URL(value).host;
  } catch {
    return null;
  }
}

/** Absolute, root-relative and relative targets keep their own match rule. */
function targetOf(raw) {
  const value = String(raw || "").trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    return { host: hostOf(value), path: pathOf(value), relative: false };
  }
  if (value.startsWith("//")) {
    return {
      host: hostOf(`https:${value}`),
      path: pathOf(`https:${value}`),
      relative: false,
    };
  }
  if (value.startsWith("/")) {
    return { host: null, path: pathOf(value), relative: false };
  }
  // `new URL("../data.json", import.meta.url)` is a relative module URL.
  // Resolve dot segments so a `../` walk can match the recorded path tail.
  const segments = [];
  for (const segment of value.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return {
    host: null,
    path: pathOf(`/${segments.join("/")}`),
    relative: true,
  };
}

function segmentsOf(value) {
  return String(value || "")
    .split("/")
    .filter(Boolean);
}

function matchesPath(pattern, requestPath, relative) {
  const expected = segmentsOf(pattern);
  const actual = segmentsOf(requestPath);
  if (relative) {
    if (expected.length === 0 || actual.length < expected.length) return false;
    return expected.every((segment, index) =>
      matchesSegment(segment, actual[actual.length - expected.length + index]),
    );
  }
  if (expected.length !== actual.length) return false;
  return expected.every((segment, index) =>
    matchesSegment(segment, actual[index]),
  );
}

function matchesSegment(pattern, value) {
  if (pattern === "*" || /\$\{[^}]+\}/.test(pattern)) return true;
  return pattern === value;
}

/**
 * Whether a statically extracted call explains one observed transaction.
 *
 * The request must carry the URL the call names: absolute calls also pin the
 * host, relative calls match the tail of the recorded path. The method must
 * agree; a POST call never explains a GET transaction.
 */
export function outboundMatchesRequest(call, request) {
  const requestMethod = String(request?.method || DEFAULT_METHOD).toUpperCase();
  const callMethod = String(call?.method || DEFAULT_METHOD).toUpperCase();
  if (callMethod !== "ANY" && callMethod !== requestMethod) return false;
  let requestUrl;
  try {
    requestUrl = new URL(String(request?.url || ""));
  } catch {
    return false;
  }
  const target = targetOf(call?.url);
  if (
    target.host &&
    target.host.toLowerCase() !== requestUrl.host.toLowerCase()
  ) {
    return false;
  }
  return matchesPath(target.path, requestUrl.pathname, target.relative);
}

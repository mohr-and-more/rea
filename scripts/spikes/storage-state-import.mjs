#!/usr/bin/env node
/**
 * Isolated storage-state import spike.
 *
 * This is deliberately not wired into the CLI, MCP server, or Studio. It
 * exercises the public `capture-browser-scenario` command with a generated
 * scenario so the existing secret resolver and redaction path stay the only
 * secret path under test.
 *
 * The import boundary is fail-closed:
 * - the state file must be an owner-only regular file at one exact path;
 * - the document is a strict `{ cookies, origins }` Playwright state;
 * - only cookies for the exact target host and local storage for the exact
 *   target origin are admitted;
 * - every admitted value becomes a generated secret reference; the child
 *   process receives those values only through a freshly built environment.
 */

import { constants, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Bundle } from "../../ui/blueprint-zip.mjs";
import { readZipEntries } from "../../ui/blueprint/fidelity.mjs";

const PROJECT_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const REA_CLI = join(PROJECT_ROOT, "scripts", "rea.mjs");

const MAX_STATE_BYTES = 512 * 1024;
const MAX_COOKIES = 500;
const MAX_ORIGINS = 100;
const MAX_LOCAL_STORAGE_ENTRIES = 2_000;
const MAX_SECRETS = 256;
const MAX_COOKIE_NAME_BYTES = 256;
const MAX_COOKIE_VALUE_BYTES = 4_096;
const MAX_COOKIE_PATH_BYTES = 1_024;
const MAX_COOKIE_TOTAL_BYTES = 64 * 1024;
const MAX_STORAGE_KEY_BYTES = 256;
const MAX_STORAGE_VALUE_BYTES = 64 * 1024;
const MAX_STORAGE_TOTAL_BYTES = 256 * 1024;
const MAX_SECRET_ENVIRONMENT_BYTES = 128 * 1024;
const MIN_REDACTED_VALUE_LENGTH = 8;
const MAX_CAPTURE_OUTPUT_BYTES = 32 * 1024 * 1024;
const DEFAULT_CAPTURE_TIMEOUT_MS = 60_000;

const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const hasControlCharacter = (value) => {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint <= 0x1f || codePoint === 0x7f) return true;
  }
  return false;
};

/**
 * Names forwarded to the capture child. This is an allowlist, not a copy of
 * the ambient environment: proxy variables, NODE_OPTIONS, provider settings
 * and unrelated credentials stay behind.
 */
export const CAPTURE_ENV_ALLOWLIST = Object.freeze([
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "HOME",
  "LANG",
  "LC_ALL",
  "LD_LIBRARY_PATH",
  "PATH",
  "TMPDIR",
  "TMP",
  "TEMP",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_RUNTIME_DIR",
]);

export class StorageStateSpikeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "StorageStateSpikeError";
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new StorageStateSpikeError(code, message);
};

const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const assertExactFields = (value, path, required, optional = []) => {
  if (!isRecord(value))
    fail("state_file_schema", `${path} must be a JSON object`);
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value))
    if (!allowed.has(key))
      fail("state_file_store", `${path} contains an unsupported field`);
  for (const key of required)
    if (!Object.hasOwn(value, key))
      fail("state_file_schema", `${path}.${key} is required`);
};

const readString = (
  value,
  path,
  { maxBytes, minLength = 0, forbidNul = false } = {},
) => {
  if (typeof value !== "string")
    fail("state_file_schema", `${path} must be a string`);
  if (value.length < minLength)
    fail("state_file_schema", `${path} is too short`);
  if (maxBytes !== undefined && Buffer.byteLength(value, "utf8") > maxBytes)
    fail("state_file_limit", `${path} exceeds its byte limit`);
  if (forbidNul && value.includes("\0"))
    fail("state_file_schema", `${path} cannot contain NUL`);
  return value;
};

const readBoolean = (value, path) => {
  if (typeof value !== "boolean")
    fail("state_file_schema", `${path} must be a boolean`);
  return value;
};

const readArray = (value, path, maxLength) => {
  if (!Array.isArray(value))
    fail("state_file_schema", `${path} must be an array`);
  if (value.length > maxLength)
    fail("state_file_limit", `${path} exceeds its entry limit`);
  return value;
};

const parseTargetUrl = (targetUrl) => {
  if (typeof targetUrl !== "string" || targetUrl === "")
    fail("target_url", "target URL must be a non-empty string");
  let url;
  try {
    url = new URL(targetUrl);
  } catch {
    fail("target_url", "target URL is not a valid HTTP(S) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    fail("target_url", "target URL must use HTTP or HTTPS");
  if (url.username !== "" || url.password !== "")
    fail("target_url", "target URL must not carry credentials");
  if (url.search !== "" || url.hash !== "")
    fail("target_url", "target URL must not carry a query or fragment");
  return {
    href: url.href,
    origin: url.origin,
    host: url.hostname.toLowerCase(),
    protocol: url.protocol,
  };
};

const readExactOrigin = (value, path) => {
  const text = readString(value, path, { maxBytes: 2_048, minLength: 1 });
  let url;
  try {
    url = new URL(text);
  } catch {
    fail("state_file_schema", `${path} must be one exact HTTP(S) origin`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    fail("state_file_schema", `${path} must use HTTP or HTTPS`);
  if (url.username !== "" || url.password !== "")
    fail("state_file_schema", `${path} must not carry credentials`);
  if (url.origin !== text)
    fail(
      "state_file_schema",
      `${path} must be one exact HTTP(S) origin without a path, query, or fragment`,
    );
  return text;
};

const readCookieDestination = (path, target) => {
  const cookiePath = readString(path, "cookie path", {
    maxBytes: MAX_COOKIE_PATH_BYTES,
    minLength: 1,
  });
  if (
    !cookiePath.startsWith("/") ||
    cookiePath.startsWith("//") ||
    cookiePath.includes("\\") ||
    cookiePath.includes("?") ||
    cookiePath.includes("#") ||
    hasControlCharacter(cookiePath)
  )
    fail(
      "state_file_schema",
      "cookie path must be one absolute path on the target origin",
    );
  if (cookiePath.split("/").some((part) => part === "." || part === ".."))
    fail("state_file_schema", "cookie path must not contain dot segments");
  let destination;
  try {
    destination = new URL(cookiePath, target.origin);
  } catch {
    fail("state_file_schema", "cookie path cannot be represented as a URL");
  }
  if (destination.origin !== target.origin)
    fail("state_file_schema", "cookie path must stay on the target origin");
  return destination.href;
};

const readCookie = (value, path, target, scanValue) => {
  assertExactFields(
    value,
    path,
    ["name", "value", "domain", "path", "expires", "httpOnly", "secure"],
    ["sameSite"],
  );
  const name = readString(value.name, `${path}.name`, {
    maxBytes: MAX_COOKIE_NAME_BYTES,
    minLength: 1,
  });
  if (!COOKIE_NAME.test(name))
    fail("state_file_schema", `${path}.name is not a valid cookie name`);
  const cookieValue = readString(value.value, `${path}.value`, {
    maxBytes: MAX_COOKIE_VALUE_BYTES,
    forbidNul: true,
  });
  if (hasControlCharacter(cookieValue))
    fail("state_file_schema", `${path}.value contains a control character`);
  const domain = readString(value.domain, `${path}.domain`, {
    maxBytes: 2_048,
    minLength: 1,
  });
  if (hasControlCharacter(domain) || /[/?#\s]/u.test(domain))
    fail("state_file_schema", `${path}.domain is not a host name`);
  const destination = readCookieDestination(value.path, target);
  if (
    typeof value.expires !== "number" ||
    !Number.isSafeInteger(value.expires) ||
    value.expires < -1
  )
    fail("state_file_schema", `${path}.expires must be -1 or a safe timestamp`);
  const httpOnly = readBoolean(value.httpOnly, `${path}.httpOnly`);
  const secure = readBoolean(value.secure, `${path}.secure`);
  const sameSite =
    value.sameSite === undefined
      ? "Lax"
      : readString(value.sameSite, `${path}.sameSite`, { minLength: 1 });
  if (!["Strict", "Lax", "None"].includes(sameSite))
    fail("state_file_schema", `${path}.sameSite is not supported`);
  if (sameSite === "None" && !secure)
    fail(
      "state_file_schema",
      `${path} cannot use SameSite=None without Secure`,
    );
  scanValue(path, cookieValue);
  return {
    name,
    value: cookieValue,
    domain,
    path: new URL(destination).pathname,
    destination,
    expires: value.expires,
    httpOnly,
    secure,
    sameSite,
  };
};

const readStorageEntries = (value, path, scanValue) => {
  const entries = readArray(value, path, MAX_LOCAL_STORAGE_ENTRIES);
  const names = new Set();
  return entries.map((entry, index) => {
    const entryPath = `${path}[${index}]`;
    assertExactFields(entry, entryPath, ["name", "value"]);
    const name = readString(entry.name, `${entryPath}.name`, {
      maxBytes: MAX_STORAGE_KEY_BYTES,
      minLength: 1,
      forbidNul: true,
    });
    if (hasControlCharacter(name))
      fail(
        "state_file_schema",
        `${entryPath}.name contains a control character`,
      );
    if (names.has(name))
      fail("state_file_schema", `${path} contains duplicate storage keys`);
    names.add(name);
    const storageValue = readString(entry.value, `${entryPath}.value`, {
      maxBytes: MAX_STORAGE_VALUE_BYTES,
      forbidNul: true,
    });
    scanValue(entryPath, storageValue);
    return { name, value: storageValue };
  });
};

const readOrigin = (value, path, scanValue) => {
  assertExactFields(value, path, ["origin", "localStorage"]);
  const origin = readExactOrigin(value.origin, `${path}.origin`);
  const entries = readStorageEntries(
    value.localStorage,
    `${path}.localStorage`,
    scanValue,
  );
  return { origin, entries };
};

const readStateFile = async (stateFile) => {
  if (
    typeof stateFile !== "string" ||
    stateFile === "" ||
    !isAbsolute(stateFile) ||
    stateFile.includes("\0")
  )
    fail("state_file_path", "state file path must be absolute");

  const uid =
    typeof process.getuid === "function" ? process.getuid() : undefined;
  if (uid === undefined)
    fail(
      "state_file_owner",
      "state file ownership cannot be checked on this platform",
    );

  let before;
  try {
    before = await lstat(stateFile);
  } catch {
    fail("state_file_read", "state file cannot be inspected");
  }
  if (before.isSymbolicLink())
    fail("state_file_type", "state file must not be a symbolic link");
  if (!before.isFile())
    fail("state_file_type", "state file must be a regular file");
  if (before.uid !== uid)
    fail("state_file_owner", "state file must be owned by the current user");
  if ((before.mode & 0o7777) !== 0o600)
    fail("state_file_mode", "state file mode must be exactly 0600");
  if (before.size > MAX_STATE_BYTES)
    fail("state_file_size", "state file exceeds its byte limit");

  let handle;
  try {
    handle = await open(
      stateFile,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_CLOEXEC ?? 0),
    );
  } catch {
    fail(
      "state_file_read",
      "state file cannot be opened without following links",
    );
  }

  let bytes;
  try {
    const opened = await handle.stat();
    if (
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.uid !== uid ||
      (opened.mode & 0o7777) !== 0o600 ||
      !opened.isFile()
    )
      fail("state_file_changed", "state file changed while it was admitted");
    if (opened.size > MAX_STATE_BYTES)
      fail("state_file_size", "state file exceeds its byte limit");
    bytes = await handle.readFile();
    if (bytes.length > MAX_STATE_BYTES)
      fail("state_file_size", "state file exceeds its byte limit");
    if (bytes.length !== opened.size)
      fail("state_file_changed", "state file changed while it was read");
  } finally {
    await handle.close();
  }

  return {
    bytes,
    source: {
      path: stateFile,
      bytes: bytes.length,
      mode: "0600",
      owner_uid: uid,
    },
  };
};

const decodeState = (bytes) => {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("state_file_encoding", "state file is not valid UTF-8");
  }
  try {
    return JSON.parse(text);
  } catch {
    fail("state_file_json", "state file is not valid JSON");
  }
};

/**
 * Build a fresh child environment. Secret values enter only this object and
 * never process.env.
 */
export const buildCaptureEnvironment = ({
  baseEnvironment = process.env,
  secrets = {},
  chromiumNoSandbox = false,
} = {}) => {
  const environment = {};
  for (const name of CAPTURE_ENV_ALLOWLIST) {
    const value = baseEnvironment[name];
    if (typeof value === "string") environment[name] = value;
  }
  if (chromiumNoSandbox) environment.REA_BROWSER_NO_SANDBOX = "true";
  for (const [name, value] of Object.entries(secrets)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name))
      fail("secret_environment", "secret environment variable name is invalid");
    if (typeof value !== "string" || value.includes("\0"))
      fail(
        "secret_environment",
        "secret environment values cannot contain NUL",
      );
    environment[name] = value;
  }
  return Object.freeze(environment);
};

const planStorageStateImport = ({ state, source, targetUrl, now }) => {
  assertExactFields(state, "state", ["cookies", "origins"]);
  const target = parseTargetUrl(targetUrl);
  const rawCookies = readArray(state.cookies, "state.cookies", MAX_COOKIES);
  const rawOrigins = readArray(state.origins, "state.origins", MAX_ORIGINS);
  const scanValues = [];
  const scanValue = (id, value) => {
    // Values below the capture redactor's threshold cannot be searched for
    // without turning ordinary short text into false positives.
    if (value.length >= MIN_REDACTED_VALUE_LENGTH)
      scanValues.push({ id, value });
  };

  const cookies = rawCookies.map((cookie, index) =>
    readCookie(cookie, `state.cookies[${index}]`, target, scanValue),
  );
  const origins = rawOrigins.map((entry, index) =>
    readOrigin(entry, `state.origins[${index}]`, scanValue),
  );

  const secrets = [];
  const secretEnvironment = {};
  const secretValues = [];
  let secretEnvironmentBytes = 0;
  const secretReference = (value) => {
    if (value.trim() === "")
      fail(
        "secret_value",
        "an admitted value is empty or whitespace and cannot be redacted",
      );
    if (value.length < MIN_REDACTED_VALUE_LENGTH)
      fail(
        "secret_value",
        "an admitted value is too short for capture redaction",
      );
    if (secrets.length >= MAX_SECRETS)
      fail("secret_limit", "the import exceeds its secret reference limit");
    const number = secrets.length + 1;
    const secretId = `session-secret-${number}`;
    const environmentVariable = `REA_SPIKE_SESSION_SECRET_${number}`;
    const environmentBytes = Buffer.byteLength(
      `${environmentVariable}=${value}`,
      "utf8",
    );
    if (
      secretEnvironmentBytes + environmentBytes >
      MAX_SECRET_ENVIRONMENT_BYTES
    )
      fail("secret_limit", "the import exceeds its secret environment budget");
    secretEnvironmentBytes += environmentBytes;
    secrets.push({
      secret_id: secretId,
      environment_variable: environmentVariable,
    });
    secretEnvironment[environmentVariable] = value;
    secretValues.push({ id: secretId, value });
    return { source: "secret", secret_id: secretId };
  };

  const dropped = {
    unrelated_cookies: 0,
    domain_cookies: 0,
    secure_cookies_unusable: 0,
    expired_cookies: 0,
    unrelated_origins: 0,
    unrelated_local_storage_entries: 0,
  };
  const flags = {
    http_only_cookies: 0,
    secure_cookies: 0,
    session_cookies: 0,
    persistent_cookies: 0,
  };
  const nowSeconds = Math.floor(now / 1_000);
  const admittedCookies = [];
  const seenCookiePaths = new Set();
  let cookieBytes = 0;

  for (const cookie of cookies) {
    const normalizedDomain = cookie.domain.toLowerCase();
    if (normalizedDomain.startsWith(".")) {
      dropped.domain_cookies += 1;
      continue;
    }
    if (normalizedDomain !== target.host) {
      dropped.unrelated_cookies += 1;
      continue;
    }
    if (cookie.secure && target.protocol !== "https:") {
      dropped.secure_cookies_unusable += 1;
      continue;
    }
    if (cookie.expires !== -1 && cookie.expires <= nowSeconds) {
      dropped.expired_cookies += 1;
      continue;
    }
    const identity = `${cookie.name}\0${cookie.path}`;
    if (seenCookiePaths.has(identity))
      fail("state_file_schema", "the target cookie set contains duplicates");
    seenCookiePaths.add(identity);
    const size =
      Buffer.byteLength(cookie.name, "utf8") +
      Buffer.byteLength(cookie.value, "utf8") +
      Buffer.byteLength(cookie.path, "utf8") +
      Buffer.byteLength(cookie.domain, "utf8");
    if (cookieBytes + size > MAX_COOKIE_TOTAL_BYTES)
      fail("state_file_limit", "target cookies exceed their total byte budget");
    cookieBytes += size;
    if (cookie.httpOnly) flags.http_only_cookies += 1;
    if (cookie.secure) flags.secure_cookies += 1;
    if (cookie.expires === -1) flags.session_cookies += 1;
    else flags.persistent_cookies += 1;
    admittedCookies.push({
      name: cookie.name,
      value: secretReference(cookie.value),
      destination: { url: cookie.destination },
      http_only: cookie.httpOnly,
      secure: cookie.secure,
      same_site: cookie.sameSite,
    });
    scanValue(`cookie:${cookie.name}`, cookie.value);
  }

  const admittedLocalStorage = [];
  let targetOriginSeen = false;
  let storageBytes = 0;
  const seenOrigins = new Set();
  for (const entry of origins) {
    if (seenOrigins.has(entry.origin))
      fail("state_file_schema", "the state file contains duplicate origins");
    seenOrigins.add(entry.origin);
    if (entry.origin !== target.origin) {
      dropped.unrelated_origins += 1;
      dropped.unrelated_local_storage_entries += entry.entries.length;
      continue;
    }
    targetOriginSeen = true;
    for (const item of entry.entries) {
      const size =
        Buffer.byteLength(item.name, "utf8") +
        Buffer.byteLength(item.value, "utf8");
      if (storageBytes + size > MAX_STORAGE_TOTAL_BYTES)
        fail(
          "state_file_limit",
          "target local storage exceeds its total byte budget",
        );
      storageBytes += size;
      admittedLocalStorage.push({
        name: item.name,
        value: secretReference(item.value),
      });
      scanValue(`localStorage:${item.name}`, item.value);
    }
  }

  if (admittedCookies.length === 0 && admittedLocalStorage.length === 0)
    fail(
      "no_target_state",
      "no target-origin state remains after exact-origin filtering",
    );

  const limitations = [
    "Only the exact target origin is imported; unrelated cookies, domain-scoped cookies, secure cookies on an HTTP target, and expired cookies are dropped.",
    "The scenario storage schema has no cookie expiry or domain field; admitted cookies are seeded host-only as session cookies for this capture.",
    "Candidate values shorter than 8 characters are not scanned because the capture redactor does not mark them.",
    "This isolated spike does not integrate with the CLI, MCP server, or UI.",
  ];
  const admission = {
    schema: "rea.spike.storage-state-import-admission",
    source,
    target_origin: target.origin,
    admitted: {
      cookies: admittedCookies.length,
      origins: targetOriginSeen ? 1 : 0,
      local_storage_entries: admittedLocalStorage.length,
      secrets: secrets.length,
    },
    dropped,
    flags,
    limitations,
  };
  const scenario = {
    browser: {
      mode: "launch",
      executable_path: "",
      headless: true,
    },
    start_url: { url: target.href },
    actions: [
      {
        step_id: "ready",
        action: "wait_for",
        locator: { kind: "css", selector: "body" },
        state: "visible",
      },
    ],
    storage: {
      cookies: admittedCookies,
      local_storage:
        admittedLocalStorage.length === 0
          ? []
          : [{ origin: target.origin, entries: admittedLocalStorage }],
      session_storage: [],
    },
    secrets,
    capture: { at_end: ["url", "dom", "storage"], events: [] },
    command_timeout_ms: 30_000,
  };
  return {
    admission,
    scenario,
    secretEnvironment,
    secretValues,
    scanValues,
    target,
  };
};

export const resolveBrowserExecutable = (explicit) => {
  const candidate =
    explicit ??
    process.env.REA_SPIKE_BROWSER ??
    [
      "/snap/chromium/current/usr/lib/chromium-browser/chrome",
      "/snap/bin/chromium",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
    ].find((path) => existsSync(path));
  if (candidate === undefined || candidate === "")
    fail(
      "browser_path",
      "no browser executable was found; pass --browser or set REA_SPIKE_BROWSER",
    );
  return candidate;
};

const assertBrowserExecutable = async (browserExecutable) => {
  if (
    typeof browserExecutable !== "string" ||
    !isAbsolute(browserExecutable) ||
    browserExecutable.includes("\0")
  )
    fail("browser_path", "browser executable path must be absolute");
  let info;
  try {
    info = await stat(browserExecutable);
  } catch {
    fail("browser_path", "browser executable is not available");
  }
  if (!info.isFile())
    fail("browser_path", "browser executable is not a regular file");
  if (process.platform !== "win32" && (info.mode & 0o111) === 0)
    fail("browser_path", "browser executable is not executable");
};

const prepareOutputDirectory = async (outputDirectory) => {
  if (!isAbsolute(outputDirectory) || outputDirectory.includes("\0"))
    fail("output_directory", "output directory must be absolute");
  try {
    await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
    await chmod(outputDirectory, 0o700);
    const existing = await readdir(outputDirectory);
    if (existing.length > 0)
      fail("output_not_empty", "output directory must be empty");
  } catch (cause) {
    if (cause instanceof StorageStateSpikeError) throw cause;
    fail("output_directory", "output directory cannot be prepared");
  }
  return outputDirectory;
};

const writePrivateArtifact = async (path, content) => {
  await writeFile(path, content, { mode: 0o600 });
  await chmod(path, 0o600);
};

const runCapture = ({ scenarioPath, environment, timeoutMs }) =>
  new Promise((resolveCapture, rejectCapture) => {
    let child;
    try {
      child = spawn(
        process.execPath,
        [
          REA_CLI,
          "capture-browser-scenario",
          scenarioPath,
          "--detail",
          "complete",
          "--json",
        ],
        {
          cwd: PROJECT_ROOT,
          env: environment,
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    } catch {
      rejectCapture(
        new StorageStateSpikeError(
          "capture_spawn",
          "capture process could not be started",
        ),
      );
      return;
    }

    let stdout = "";
    let stderr = "";
    let overflow = false;
    let timedOut = false;
    let settled = false;
    const append = (current, chunk) => {
      if (current.length >= MAX_CAPTURE_OUTPUT_BYTES) {
        overflow = true;
        return current;
      }
      return (current + chunk.toString("utf8")).slice(
        0,
        MAX_CAPTURE_OUTPUT_BYTES,
      );
    };
    child.stdout.on("data", (chunk) => {
      stdout = append(stdout, chunk);
      if (overflow) child.kill("SIGKILL");
    });
    child.stderr.on("data", (chunk) => {
      stderr = append(stderr, chunk);
      if (overflow) child.kill("SIGKILL");
    });
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
    }, timeoutMs);
    timeout.unref();

    const settle = (value, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error === undefined) resolveCapture(value);
      else rejectCapture(error);
    };
    child.on("error", () => {
      settle(
        undefined,
        new StorageStateSpikeError(
          "capture_spawn",
          "capture process could not be started",
        ),
      );
    });
    child.on("close", (code, signal) => {
      settle({
        code,
        signal: signal ?? null,
        stdout,
        stderr,
        overflow,
        timedOut,
      });
    });
  });

const secretSpellings = (value) => {
  const spellings = new Set([value]);
  try {
    spellings.add(JSON.stringify(value).slice(1, -1));
  } catch {
    // A lone surrogate still has its raw spelling above.
  }
  try {
    spellings.add(encodeURIComponent(value));
    spellings.add(encodeURIComponent(value).replaceAll("%20", "+"));
  } catch {
    // Unpaired surrogates cannot be percent-encoded.
  }
  return [...spellings].filter((spelling) => spelling !== "");
};

const scanArtifactsForSecrets = async ({ artifacts, zipPath, values }) => {
  const buffers = [];
  for (const [name, content] of artifacts)
    buffers.push([
      name,
      Buffer.isBuffer(content) ? content : Buffer.from(content),
    ]);
  const zipBuffer = await readFile(zipPath);
  buffers.push(["capture.zip", zipBuffer]);
  let entries;
  try {
    entries = readZipEntries(zipBuffer);
  } catch {
    fail("zip_read", "capture ZIP cannot be read for the leak scan");
  }
  for (const entry of entries)
    buffers.push([`capture.zip#${entry.name}`, entry.bytes]);

  const leaks = [];
  const seen = new Set();
  for (const [artifact, buffer] of buffers) {
    for (const value of values) {
      for (const spelling of secretSpellings(value.value)) {
        if (!buffer.includes(Buffer.from(spelling, "utf8"))) continue;
        const identity = `${artifact}\0${value.id}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        leaks.push({ artifact, value_id: value.id });
      }
    }
  }
  return {
    clean: leaks.length === 0,
    scanned_artifacts: buffers.map(([name]) => name),
    zip_entry_count: entries.length,
    leaks,
  };
};

export const runStorageStateSpike = async ({
  stateFile,
  targetUrl,
  outputDirectory,
  browserExecutable,
  noSandbox = false,
  baseEnvironment = process.env,
  captureTimeoutMs = DEFAULT_CAPTURE_TIMEOUT_MS,
  now = Date.now(),
} = {}) => {
  const { bytes, source } = await readStateFile(stateFile);
  const plan = planStorageStateImport({
    state: decodeState(bytes),
    source,
    targetUrl,
    now,
  });
  await assertBrowserExecutable(browserExecutable);
  const output = await prepareOutputDirectory(outputDirectory);

  plan.scenario.browser.executable_path = browserExecutable;
  const scenarioText = `${JSON.stringify(plan.scenario, null, 2)}\n`;
  const admissionText = `${JSON.stringify(plan.admission, null, 2)}\n`;
  const scenarioPath = join(output, "scenario.json");
  const admissionPath = join(output, "admission.json");
  const evidencePath = join(output, "capture.json");
  const stdoutPath = join(output, "capture.stdout.log");
  const stderrPath = join(output, "capture.stderr.log");
  const zipPath = join(output, "capture.zip");
  const scanPath = join(output, "scan.json");

  await writePrivateArtifact(scenarioPath, scenarioText);
  await writePrivateArtifact(admissionPath, admissionText);

  const environment = buildCaptureEnvironment({
    baseEnvironment,
    secrets: plan.secretEnvironment,
    chromiumNoSandbox: noSandbox,
  });
  const startedAt = Date.now();
  const capture = await runCapture({
    scenarioPath,
    environment,
    timeoutMs: captureTimeoutMs,
  });
  const durationMs = Date.now() - startedAt;

  await writePrivateArtifact(evidencePath, capture.stdout);
  await writePrivateArtifact(stdoutPath, capture.stdout);
  await writePrivateArtifact(stderrPath, capture.stderr);

  const artifacts = new Map([
    ["scenario.json", scenarioText],
    ["admission.json", admissionText],
    ["capture.json", capture.stdout],
    ["capture.stdout.log", capture.stdout],
    ["capture.stderr.log", capture.stderr],
  ]);
  const bundle = new Bundle();
  for (const [name, content] of artifacts) bundle.addData(name, content);
  const zipBuffer = bundle.toBuffer(new Date(0));
  await writePrivateArtifact(zipPath, zipBuffer);

  const values = [...plan.secretValues, ...plan.scanValues];
  const scan = await scanArtifactsForSecrets({
    artifacts,
    zipPath,
    values,
  });
  const scanText = `${JSON.stringify(
    {
      schema: "rea.spike.storage-state-import-scan",
      clean: scan.clean,
      zip_entry_count: scan.zip_entry_count,
      scanned_artifacts: scan.scanned_artifacts,
      leaks: scan.leaks,
    },
    null,
    2,
  )}\n`;
  await writePrivateArtifact(scanPath, scanText);

  if (capture.timedOut)
    throw new StorageStateSpikeError(
      "capture_timeout",
      "capture process reached its deadline",
    );
  if (capture.overflow)
    throw new StorageStateSpikeError(
      "capture_output",
      "capture output exceeded its byte budget",
    );
  if (capture.code !== 0)
    throw new StorageStateSpikeError(
      "capture_failed",
      `capture process exited with code ${String(capture.code)}`,
    );
  if (!scan.clean) {
    const names = [...new Set(scan.leaks.map(({ artifact }) => artifact))].join(
      ", ",
    );
    throw new StorageStateSpikeError(
      "secret_leak",
      `captured artifacts contain imported values: ${names}`,
    );
  }

  return {
    schema: "rea.spike.storage-state-import",
    target_origin: plan.target.origin,
    admission: plan.admission,
    capture: {
      exit_code: capture.code,
      signal: capture.signal,
      duration_ms: durationMs,
    },
    artifacts: {
      output_directory: output,
      scenario: scenarioPath,
      admission: admissionPath,
      evidence: evidencePath,
      stdout_log: stdoutPath,
      stderr_log: stderrPath,
      zip: zipPath,
      scan: scanPath,
    },
    scan: {
      clean: scan.clean,
      artifact_count: scan.scanned_artifacts.length,
      zip_entry_count: scan.zip_entry_count,
      leak_count: scan.leaks.length,
    },
    limitations: plan.admission.limitations,
  };
};

const usage = `Usage:
  node scripts/spikes/storage-state-import.mjs \\
    --state /absolute/path/storage-state.json \\
    --url http://127.0.0.1:3000/ \\
    --output /absolute/empty/output-directory \\
    [--browser /absolute/path/to/chromium] [--no-sandbox] [--timeout-ms 60000]
`;

const parseArguments = (argv) => {
  const options = { noSandbox: false };
  const takeValue = (name, index) => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--"))
      fail("usage", `${name} requires a value`);
    return value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else if (argument === "--state") {
      options.stateFile = takeValue(argument, index);
      index += 1;
    } else if (argument === "--url") {
      options.targetUrl = takeValue(argument, index);
      index += 1;
    } else if (argument === "--output") {
      options.outputDirectory = takeValue(argument, index);
      index += 1;
    } else if (argument === "--browser") {
      options.browserExecutable = takeValue(argument, index);
      index += 1;
    } else if (argument === "--timeout-ms") {
      const value = Number(takeValue(argument, index));
      if (!Number.isSafeInteger(value) || value <= 0)
        fail("usage", "--timeout-ms must be a positive integer");
      options.captureTimeoutMs = value;
      index += 1;
    } else if (argument === "--no-sandbox") {
      options.noSandbox = true;
    } else {
      fail("usage", "unknown argument");
    }
  }
  if (!options.help) {
    if (options.stateFile === undefined) fail("usage", "--state is required");
    if (options.targetUrl === undefined) fail("usage", "--url is required");
    if (options.outputDirectory === undefined)
      fail("usage", "--output is required");
  }
  return options;
};

const main = async () => {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(usage);
    return;
  }
  const result = await runStorageStateSpike({
    stateFile: options.stateFile,
    targetUrl: options.targetUrl,
    outputDirectory: options.outputDirectory,
    browserExecutable: resolveBrowserExecutable(options.browserExecutable),
    noSandbox: options.noSandbox,
    ...(options.captureTimeoutMs === undefined
      ? {}
      : { captureTimeoutMs: options.captureTimeoutMs }),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        target_origin: result.target_origin,
        admission: result.admission,
        capture: result.capture,
        artifacts: result.artifacts,
        scan: result.scan,
      },
      null,
      2,
    )}\n`,
  );
};

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().catch((cause) => {
    const code =
      cause instanceof StorageStateSpikeError ? cause.code : "spike_failure";
    const message =
      cause instanceof StorageStateSpikeError
        ? cause.message
        : "storage-state spike failed";
    process.stderr.write(`${code}: ${message}\n`);
    process.exitCode = 1;
  });
}

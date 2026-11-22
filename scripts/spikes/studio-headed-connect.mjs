import { spawn } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";

import {
  applyBrowserRuntimeEnvironment,
  findManagedChrome,
} from "../../ui/browser-runtime.mjs";

const PROJECT_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const REA_CLI = join(PROJECT_ROOT, "scripts", "rea.mjs");
const CACHE_ROOT = join(PROJECT_ROOT, ".cache");
const BROWSER_LOG_LIMIT = 64 * 1024;
const CAPTURE_OUTPUT_LIMIT = 32 * 1024 * 1024;
const BROWSER_START_TIMEOUT_MS = 20_000;
const BROWSER_EXIT_TIMEOUT_MS = 10_000;
const DEFAULT_LOGIN_TIMEOUT_MS = 30_000;
const DEFAULT_CAPTURE_TIMEOUT_MS = 60_000;
const MIN_SECRET_LENGTH = 8;

const BROWSER_ENVIRONMENT_NAMES = Object.freeze([
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "HOME",
  "LANG",
  "LC_ALL",
  "LD_LIBRARY_PATH",
  "PATH",
  "SNAP",
  "SNAP_INSTANCE_NAME",
  "SNAP_NAME",
  "SNAP_REVISION",
  "SNAP_USER_COMMON",
  "SNAP_USER_DATA",
  "TEMP",
  "TMP",
  "TMPDIR",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_RUNTIME_DIR",
]);
const CAPTURE_ENVIRONMENT_NAMES = BROWSER_ENVIRONMENT_NAMES;
const CAPTURE_SECRET_NAMES = Object.freeze({
  cookie: "REA_SPIKE_HEADED_COOKIE",
  session: "REA_SPIKE_HEADED_SESSION",
  indexed: "REA_SPIKE_HEADED_INDEXED",
});
const SECRET_IDS = Object.freeze({
  cookie: "headed-cookie",
  session: "headed-session",
  indexed: "headed-indexed",
});

/**
 * A local proof of the Studio headed-login handoff. It intentionally does not
 * import the Studio server or touch the CLI/MCP contracts: the existing
 * capture-browser-scenario command is the connect-mode consumer under test.
 */
export class StudioHeadedConnectError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "StudioHeadedConnectError";
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new StudioHeadedConnectError(code, message);
};

const delay = (milliseconds) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));

const isExecutableFile = async (path) => {
  try {
    const info = await stat(path);
    return (
      info.isFile() &&
      (process.platform === "win32" || (info.mode & 0o111) !== 0)
    );
  } catch {
    return false;
  }
};

const copyAllowedEnvironment = (baseEnvironment, names) => {
  const environment = {};
  for (const name of names) {
    const value = baseEnvironment?.[name];
    if (typeof value === "string") environment[name] = value;
  }
  return environment;
};

const buildBrowserEnvironment = (baseEnvironment) => {
  const environment = copyAllowedEnvironment(
    baseEnvironment,
    BROWSER_ENVIRONMENT_NAMES,
  );
  applyBrowserRuntimeEnvironment(environment);
  return Object.freeze(environment);
};

const validateSecret = (name, value) => {
  if (typeof value !== "string" || value.length < MIN_SECRET_LENGTH)
    fail("secret_value", `${name} must be a string of at least 8 characters`);
  if (value.includes("\0")) fail("secret_value", `${name} cannot contain NUL`);
};

const buildCaptureEnvironment = (baseEnvironment, secrets) => {
  const environment = copyAllowedEnvironment(
    baseEnvironment,
    CAPTURE_ENVIRONMENT_NAMES,
  );
  for (const [name, value] of Object.entries(secrets)) {
    validateSecret(name, value);
    environment[name] = value;
  }
  return Object.freeze(environment);
};

export const resolveStudioBrowser = async ({
  managedBrowsersDirectory,
  browserExecutable,
} = {}) => {
  const managed = await findManagedChrome(managedBrowsersDirectory);
  if (managed) return { path: managed, source: "managed", managed: true };

  if (browserExecutable !== undefined) {
    if (
      typeof browserExecutable !== "string" ||
      !isAbsolute(browserExecutable) ||
      browserExecutable.includes("\0") ||
      !(await isExecutableFile(browserExecutable))
    )
      fail("browser_path", "the explicit browser executable is not usable");
    return {
      path: resolve(browserExecutable),
      source: "explicit",
      managed: false,
    };
  }

  const candidates = [
    [process.env.REA_SPIKE_BROWSER, "REA_SPIKE_BROWSER"],
    [process.env.REA_BROWSER_EXECUTABLE, "REA_BROWSER_EXECUTABLE"],
    ["/snap/chromium/current/usr/lib/chromium-browser/chrome", "snap"],
    ["/snap/bin/chromium", "snap"],
    ["/usr/bin/chromium", "system"],
    ["/usr/bin/chromium-browser", "system"],
    ["/usr/bin/google-chrome", "system"],
    ["/usr/bin/google-chrome-stable", "system"],
  ];
  for (const [candidate, source] of candidates) {
    if (
      typeof candidate === "string" &&
      isAbsolute(candidate) &&
      (await isExecutableFile(candidate))
    )
      return { path: resolve(candidate), source, managed: false };
  }
  fail(
    "browser_path",
    "no managed or explicit Chromium executable was found; set REA_SPIKE_BROWSER",
  );
};

const readProcCmdline = async (pid) => {
  if (pid === undefined || process.platform !== "linux") return undefined;
  try {
    return (await readFile(`/proc/${pid}/cmdline`, "utf8"))
      .split("\0")
      .filter(Boolean);
  } catch {
    return undefined;
  }
};

const prepareOutputDirectory = async (outputDirectory) => {
  if (
    typeof outputDirectory !== "string" ||
    !isAbsolute(outputDirectory) ||
    outputDirectory.includes("\0")
  )
    fail("output_directory", "output directory must be an absolute path");
  try {
    await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
    await chmod(outputDirectory, 0o700);
    if ((await readdir(outputDirectory)).length > 0)
      fail("output_not_empty", "output directory must be empty");
  } catch (cause) {
    if (cause instanceof StudioHeadedConnectError) throw cause;
    fail("output_directory", "output directory cannot be prepared");
  }
  return resolve(outputDirectory);
};

const writePrivateArtifact = async (path, content) => {
  await writeFile(path, content, { mode: 0o600 });
  await chmod(path, 0o600);
};

const appendBounded = (current, chunk, limit) => {
  if (current.length >= limit) return current;
  return (current + chunk.toString("utf8")).slice(0, limit);
};

const fetchJson = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
  if (!response.ok)
    throw new Error(`CDP request failed with ${response.status}`);
  return response.json();
};

const waitForBrowserEndpoint = async ({
  profilePath,
  child,
  spawnError,
  timeoutMs,
}) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawnError() !== undefined)
      fail("browser_start", "the browser process could not be started");
    if (child.exitCode !== null || child.signalCode !== null)
      fail("browser_start", "the browser exited before CDP became available");
    const activePort = await readFile(
      join(profilePath, "DevToolsActivePort"),
      "utf8",
    ).catch(() => null);
    if (activePort !== null) {
      const port = Number(activePort.split(/\r?\n/u)[0]);
      if (Number.isInteger(port) && port > 0 && port < 65_536) {
        const endpoint = `http://127.0.0.1:${port}`;
        try {
          const targets = await fetchJson(`${endpoint}/json/list`);
          const target = targets.find(({ type }) => type === "page");
          if (target !== undefined)
            return { endpoint, targetId: target.id, target };
        } catch {
          // The HTTP discovery endpoint can trail DevToolsActivePort.
        }
      }
    }
    await delay(50);
  }
  fail(
    "browser_start_timeout",
    "the browser did not expose a loopback CDP target",
  );
};

const launchHeadedBrowser = async ({ browser, noSandbox, baseEnvironment }) => {
  const environment = buildBrowserEnvironment(baseEnvironment);
  if (!environment.DISPLAY && !environment.WAYLAND_DISPLAY)
    fail("display_unavailable", "headed login requires a graphical display");
  await mkdir(CACHE_ROOT, { recursive: true });
  const profilePath = await mkdtemp(
    join(CACHE_ROOT, "rea-studio-headed-connect-"),
  );
  await chmod(profilePath, 0o700);
  const args = [
    "--remote-debugging-port=0",
    `--user-data-dir=${profilePath}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-extensions-with-background-pages",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-dev-shm-usage",
    "--disable-extensions",
    "--disable-features=MediaRouter,OptimizationHints,Translate",
    "--disable-gpu",
    "--disable-sync",
    "--password-store=basic",
    "--window-size=1280,900",
    "about:blank",
  ];
  if (noSandbox) args.unshift("--no-sandbox");

  let spawnError;
  const child = spawn(browser.path, args, {
    cwd: PROJECT_ROOT,
    env: environment,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout = appendBounded(stdout, chunk, BROWSER_LOG_LIMIT);
  });
  child.stderr.on("data", (chunk) => {
    stderr = appendBounded(stderr, chunk, BROWSER_LOG_LIMIT);
  });
  child.on("error", (error) => {
    spawnError = error;
  });
  const exitPromise = new Promise((resolveExit) => {
    child.on("close", (code, signal) => resolveExit({ code, signal }));
  });

  try {
    const { endpoint, targetId, target } = await waitForBrowserEndpoint({
      profilePath,
      child,
      spawnError: () => spawnError,
      timeoutMs: BROWSER_START_TIMEOUT_MS,
    });
    if (spawnError !== undefined)
      fail("browser_start", "the browser process could not be started");
    const cmdline = await readProcCmdline(child.pid);
    if (process.platform === "linux" && cmdline === undefined)
      fail("process_cmdline", "could not verify the browser command line");
    // Snap Chromium rewrites /proc/<pid>/cmdline to one space-separated
    // argument; test the joined text rather than array element equality.
    const cmdlineText = cmdline?.join(" ") ?? "";
    if (cmdlineText.includes("--headless"))
      fail("not_headed", "the browser process was launched headless");
    if (
      cmdline !== undefined &&
      !cmdlineText.includes(`--user-data-dir=${profilePath}`)
    )
      fail(
        "profile_ownership",
        "the browser did not use the owned temporary profile",
      );

    return {
      args,
      browser,
      child,
      endpoint,
      environment,
      exitPromise,
      headed: true,
      headlessFlagAbsent: !args.includes("--headless"),
      profilePath,
      stdout: () => stdout,
      stderr: () => stderr,
      targetId,
      targetUrl: target.url,
    };
  } catch (cause) {
    // The caller receives a launched handle only on success. Do not leak the
    // browser or profile when discovery rejects a process we already own.
    child.kill("SIGKILL");
    await waitForExit(exitPromise, BROWSER_EXIT_TIMEOUT_MS);
    await rm(profilePath, {
      recursive: true,
      force: true,
      maxRetries: 3,
    }).catch(() => undefined);
    throw cause;
  }
};

const connectToBrowser = async (endpoint) => {
  let browser;
  try {
    browser = await chromium.connectOverCDP(endpoint, {
      timeout: 15_000,
      noDefaults: true,
    });
    const contexts = browser.contexts();
    if (contexts.length !== 1)
      fail("browser_context", "the browser did not expose one owned context");
    const context = contexts[0];
    const pages = context.pages();
    const page = pages.find(({ url }) => url === "about:blank") ?? pages[0];
    if (page === undefined)
      fail("browser_page", "the browser has no page target");
    return { browser, context, page };
  } catch (cause) {
    await browser?.close().catch(() => undefined);
    if (cause instanceof StudioHeadedConnectError) throw cause;
    fail("browser_connect", "Playwright could not attach to the CDP browser");
  }
};

const readIndexedValue = (page, { database, store, key }) =>
  page.evaluate(
    ({ database, store, key }) =>
      new Promise((resolveValue, reject) => {
        const request = globalThis.indexedDB.open(database);
        request.onerror = () => reject(request.error);
        request.onblocked = () =>
          reject(new Error("IndexedDB open is blocked"));
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(store))
            request.result.createObjectStore(store);
        };
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(store)) {
            db.close();
            reject(new Error("IndexedDB store is missing"));
            return;
          }
          let transaction;
          try {
            transaction = db.transaction(store, "readonly");
          } catch (cause) {
            db.close();
            reject(cause);
            return;
          }
          const get = transaction.objectStore(store).get(key);
          get.onsuccess = () => {
            const value = get.result;
            db.close();
            resolveValue(value);
          };
          get.onerror = () => {
            db.close();
            reject(get.error);
          };
        };
      }),
    { database, store, key },
  );

const readLoginState = async ({
  context,
  page,
  appUrl,
  cookieName,
  sessionStorageKey,
  indexedDb,
}) => {
  const cookie = (await context.cookies(appUrl)).find(
    ({ name }) => name === cookieName,
  );
  const session = await page.evaluate(
    (key) => globalThis.sessionStorage.getItem(key),
    sessionStorageKey,
  );
  const indexed = await readIndexedValue(page, indexedDb);
  return { cookie, session, indexed };
};

const assertLoginState = (
  state,
  { cookieSecret, sessionSecret, indexedSecret },
) => {
  if (state.cookie === undefined)
    fail("login_cookie", "the login fixture did not set the target cookie");
  if (state.cookie.value !== cookieSecret)
    fail("login_cookie", "the target cookie value changed");
  if (state.cookie.httpOnly !== true)
    fail("login_cookie", "the login cookie is not HttpOnly");
  if (state.session !== sessionSecret)
    fail("login_session", "the login fixture did not persist sessionStorage");
  if (state.indexed !== indexedSecret)
    fail("login_indexed_db", "the login fixture did not persist IndexedDB");
};

const performLogin = async ({
  connection,
  loginUrl,
  appUrl,
  loginSelector,
  readySelector,
  cookieName,
  sessionStorageKey,
  indexedDb,
  loginTimeoutMs,
}) => {
  const { page } = connection;
  try {
    await page.goto(loginUrl, {
      waitUntil: "load",
      timeout: loginTimeoutMs,
    });
    await page.locator(loginSelector).click({ timeout: loginTimeoutMs });
    await page
      .locator(readySelector)
      .waitFor({ state: "visible", timeout: loginTimeoutMs });
  } catch {
    fail("login_flow", "the headed login fixture did not complete");
  }
  const finalUrl = page.url();
  if (new URL(finalUrl).origin !== new URL(appUrl).origin)
    fail("login_origin", "the login flow left the target origin");
  return readLoginState({
    context: connection.context,
    page,
    appUrl,
    cookieName,
    sessionStorageKey,
    indexedDb,
  });
};

const buildScenario = ({ endpoint, targetId, appUrl, readySelector }) => {
  const scenario = {
    browser: {
      mode: "connect",
      cdp_endpoint: endpoint,
      target_id: targetId,
    },
    start_url: { url: appUrl },
    actions: [
      {
        step_id: "app_ready",
        action: "wait_for",
        locator: { kind: "css", selector: readySelector },
        state: "visible",
      },
    ],
    storage: { cookies: [], local_storage: [], session_storage: [] },
    secrets: [
      {
        secret_id: SECRET_IDS.cookie,
        environment_variable: CAPTURE_SECRET_NAMES.cookie,
      },
      {
        secret_id: SECRET_IDS.session,
        environment_variable: CAPTURE_SECRET_NAMES.session,
      },
      {
        secret_id: SECRET_IDS.indexed,
        environment_variable: CAPTURE_SECRET_NAMES.indexed,
      },
    ],
    capture: {
      at_end: ["url", "dom", "storage", "screenshot"],
      events: [],
    },
    command_timeout_ms: 30_000,
  };
  return { scenario, scenarioText: `${JSON.stringify(scenario, null, 2)}\n` };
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
        new StudioHeadedConnectError(
          "capture_spawn",
          "the capture process could not be started",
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
      if (current.length >= CAPTURE_OUTPUT_LIMIT) {
        overflow = true;
        return current;
      }
      return (current + chunk.toString("utf8")).slice(0, CAPTURE_OUTPUT_LIMIT);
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
        new StudioHeadedConnectError(
          "capture_spawn",
          "the capture process could not be started",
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

const scanForSecrets = ({ texts, values }) => {
  const leaks = [];
  for (const [artifact, text] of texts) {
    for (const [valueId, value] of values) {
      if (text.includes(value)) leaks.push({ artifact, value_id: valueId });
    }
  }
  return { clean: leaks.length === 0, leaks };
};

const inspectEvidence = ({
  evidence,
  cookieName,
  sessionStorageKey,
  appUrl,
  cookieSecret,
  sessionSecret,
  indexedSecret,
}) => {
  const capture = evidence.normalized_result ?? evidence.capture ?? evidence;
  const browser = capture?.browser;
  if (browser?.mode !== "connect")
    fail("evidence_mode", "the capture did not use connect mode");
  if (browser.process_ownership !== "external")
    fail("evidence_ownership", "the capture claimed to own the browser");
  if (browser.cleanup !== "disconnected-external")
    fail(
      "evidence_cleanup",
      "the capture did not report an external disconnect",
    );

  const finalStep = capture.steps?.at(-1);
  if (finalStep?.status !== "completed")
    fail("evidence_step", "the final capture step did not complete");
  const finalUrl = finalStep.after_url;
  const finalUrlText = typeof finalUrl === "string" ? finalUrl : finalUrl?.url;
  if (typeof finalUrlText !== "string")
    fail("evidence_url", "the final capture did not report a URL");
  const artifacts = finalStep.artifacts;
  if (artifacts?.storage?.state !== "captured")
    fail("evidence_storage", "the capture did not retain storage evidence");
  if (artifacts.dom?.state !== "captured")
    fail("evidence_dom", "the capture did not retain DOM evidence");

  const cookie = artifacts.storage.value.cookies.find(
    ({ name }) => name === cookieName,
  );
  if (cookie === undefined)
    fail("evidence_cookie", "the capture did not retain the login cookie");
  if (cookie.value_state !== "redacted-secret" || cookie.value_sha256 !== null)
    fail("evidence_cookie", "the login cookie was not redacted");
  if (cookie.http_only !== true)
    fail("evidence_cookie", "the capture lost the cookie's HttpOnly flag");

  const session = artifacts.storage.value.session_storage.find(
    ({ name }) => name === sessionStorageKey,
  );
  if (session === undefined)
    fail("evidence_session", "the capture did not retain sessionStorage");
  if (
    session.value_state !== "redacted-secret" ||
    session.value_sha256 !== null
  )
    fail("evidence_session", "sessionStorage was not redacted");

  const screenshot = artifacts.screenshot;
  if (screenshot.state !== "missing")
    fail("evidence_screenshot", "the capture retained a screenshot");
  if (!/withheld/u.test(screenshot.reason ?? ""))
    fail("evidence_screenshot", "the screenshot is not marked as withheld");
  if ("value" in screenshot)
    fail("evidence_screenshot", "the withheld screenshot carries a value");

  const dom = artifacts.dom.value.text;
  if (
    dom.includes(cookieSecret) ||
    dom.includes(sessionSecret) ||
    dom.includes(indexedSecret)
  )
    fail("evidence_dom", "the DOM evidence contains an imported value");
  if (!dom.includes(`[REDACTED:${SECRET_IDS.session}]`))
    fail("evidence_dom", "the session value was not redacted in the DOM");
  if (!dom.includes(`[REDACTED:${SECRET_IDS.indexed}]`))
    fail("evidence_dom", "the IndexedDB value was not redacted in the DOM");

  const secretReferences = capture.scenario?.secret_references ?? [];
  for (const secretId of Object.values(SECRET_IDS))
    if (!secretReferences.includes(secretId))
      fail(
        "evidence_secrets",
        "the scenario did not declare every session secret",
      );

  if (new URL(finalUrlText).origin !== new URL(appUrl).origin)
    fail("evidence_origin", "the final capture left the target origin");

  return {
    browser: {
      mode: browser.mode,
      process_ownership: browser.process_ownership,
      cleanup: browser.cleanup,
      product: browser.product,
      version: browser.version,
    },
    cookie: {
      name: cookie.name,
      http_only: cookie.http_only,
      secure: cookie.secure,
      same_site: cookie.same_site,
      redacted: true,
    },
    session_storage: {
      name: session.name,
      redacted: true,
    },
    screenshot: {
      requested: true,
      state: screenshot.state,
      withheld: true,
      reason: screenshot.reason,
      has_value: false,
    },
    secret_references: secretReferences,
    final_url: finalUrlText,
  };
};

const checkSameContext = async ({
  connection,
  launched,
  endpoint,
  targetId,
  appUrl,
  cookieName,
  sessionStorageKey,
  indexedDb,
  cookieSecret,
  sessionSecret,
  indexedSecret,
}) => {
  const targets = await fetchJson(`${endpoint}/json/list`);
  const target = targets.find(
    ({ id, type }) => id === targetId && type === "page",
  );
  if (target === undefined)
    fail("context_target", "the connect capture removed the owned target");
  if (launched.child.exitCode !== null || launched.child.signalCode !== null)
    fail("context_browser", "the browser exited during the connect capture");

  let activeConnection = connection;
  let reconnected = false;
  if (!connection.browser.isConnected()) {
    activeConnection = await connectToBrowser(endpoint);
    reconnected = true;
  }
  if (activeConnection.page.isClosed())
    fail("context_page", "the connect capture closed the owned page");
  const state = await readLoginState({
    context: activeConnection.context,
    page: activeConnection.page,
    appUrl,
    cookieName,
    sessionStorageKey,
    indexedDb,
  });
  assertLoginState(state, { cookieSecret, sessionSecret, indexedSecret });
  if (new URL(activeConnection.page.url()).origin !== new URL(appUrl).origin)
    fail("context_origin", "the target page left the app origin");

  return {
    result: {
      target_id_preserved: target.id === targetId,
      target_url_preserved: target.url === appUrl,
      browser_alive_after_capture: true,
      page_open_after_capture: true,
      control_connection_alive:
        !reconnected && connection.browser.isConnected(),
      reconnected,
      cookie_present_after_capture: true,
      session_storage_present_after_capture: true,
      indexed_db_present_after_capture: true,
      values_preserved: true,
    },
    connection: activeConnection,
  };
};

const waitForExit = async (exitPromise, timeoutMs) => {
  let timer;
  const timeout = new Promise((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout(false), timeoutMs);
  });
  try {
    return await Promise.race([exitPromise.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

const waitForEndpointClosed = async (endpoint, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${endpoint}/json/version`, {
        signal: AbortSignal.timeout(500),
      });
      if (!response.ok) return true;
      await response.arrayBuffer();
    } catch {
      return true;
    }
    await delay(100);
  }
  return false;
};

const cleanupBrowser = async ({
  connection,
  launched,
  endpoint,
  profilePath,
}) => {
  let browserCloseFailed = false;
  try {
    if (connection?.browser.isConnected()) {
      const session = await connection.browser.newBrowserCDPSession();
      await session.send("Browser.close", {}, { timeout: 5_000 });
    }
  } catch {
    browserCloseFailed = true;
  }
  await connection?.browser.close().catch(() => undefined);

  let browserExited = true;
  if (launched?.child !== undefined) {
    if (
      launched.child.exitCode === null &&
      launched.child.signalCode === null
    ) {
      launched.child.kill("SIGTERM");
      browserExited = await waitForExit(
        launched.exitPromise,
        BROWSER_EXIT_TIMEOUT_MS,
      );
    }
    if (!browserExited) {
      launched.child.kill("SIGKILL");
      browserExited = await waitForExit(
        launched.exitPromise,
        BROWSER_EXIT_TIMEOUT_MS,
      );
    }
  }

  const endpointClosed =
    endpoint === undefined
      ? true
      : await waitForEndpointClosed(endpoint, 5_000);
  let profileRemoved = true;
  if (profilePath !== undefined) {
    if (!browserExited) profileRemoved = false;
    else {
      await rm(profilePath, {
        recursive: true,
        force: true,
        maxRetries: 3,
      }).catch(() => undefined);
      profileRemoved = (await stat(profilePath).catch(() => null)) === null;
    }
  }
  return {
    ok: browserExited && endpointClosed && profileRemoved,
    browser_exited: browserExited,
    endpoint_closed: endpointClosed,
    profile_removed: profileRemoved,
    browser_close_error: browserCloseFailed,
  };
};

/**
 * Launch one headed, Studio-owned temporary Chromium, perform a synthetic
 * login in it, then run the ordinary connect-mode capture against the same
 * target. IndexedDB is read from that same target after the capture because
 * the scenario storage contract does not carry IndexedDB in its evidence.
 */
export const runStudioHeadedConnectSpike = async ({
  loginUrl,
  appUrl,
  outputDirectory,
  cookieSecret,
  sessionSecret,
  indexedSecret,
  cookieName = "studio_session",
  sessionStorageKey = "studio_token",
  indexedDb = {
    database: "studio-login",
    store: "tokens",
    key: "token",
  },
  loginSelector = "#login",
  readySelector = "#app-ready",
  browserExecutable,
  managedBrowsersDirectory,
  noSandbox = false,
  baseEnvironment = process.env,
  loginTimeoutMs = DEFAULT_LOGIN_TIMEOUT_MS,
  captureTimeoutMs = DEFAULT_CAPTURE_TIMEOUT_MS,
} = {}) => {
  validateSecret("cookieSecret", cookieSecret);
  validateSecret("sessionSecret", sessionSecret);
  validateSecret("indexedSecret", indexedSecret);
  if (typeof loginUrl !== "string" || typeof appUrl !== "string")
    fail("target_url", "loginUrl and appUrl are required");
  const loginOrigin = new URL(loginUrl).origin;
  const appOrigin = new URL(appUrl).origin;
  if (loginOrigin !== appOrigin)
    fail("target_url", "login and app URLs must share one exact origin");

  const browser = await resolveStudioBrowser({
    browserExecutable,
    managedBrowsersDirectory,
  });
  const output = await prepareOutputDirectory(outputDirectory);
  const scenarioPath = join(output, "scenario.json");
  const evidencePath = join(output, "capture.json");
  const stdoutPath = join(output, "capture.stdout.log");
  const stderrPath = join(output, "capture.stderr.log");
  let launched;
  let connection;
  let report;

  try {
    launched = await launchHeadedBrowser({
      browser,
      noSandbox,
      baseEnvironment,
    });
    connection = await connectToBrowser(launched.endpoint);
    const before = await performLogin({
      connection,
      loginUrl,
      appUrl,
      loginSelector,
      readySelector,
      cookieName,
      sessionStorageKey,
      indexedDb,
      loginTimeoutMs,
    });
    assertLoginState(before, {
      cookieSecret,
      sessionSecret,
      indexedSecret,
    });

    const built = buildScenario({
      endpoint: launched.endpoint,
      targetId: launched.targetId,
      appUrl,
      readySelector,
    });
    const values = [
      [SECRET_IDS.cookie, cookieSecret],
      [SECRET_IDS.session, sessionSecret],
      [SECRET_IDS.indexed, indexedSecret],
    ];
    for (const [valueId, value] of values)
      if (built.scenarioText.includes(value))
        fail("scenario_secret", `${valueId} was written into scenario.json`);
    await writePrivateArtifact(scenarioPath, built.scenarioText);

    const environment = buildCaptureEnvironment(baseEnvironment, {
      [CAPTURE_SECRET_NAMES.cookie]: cookieSecret,
      [CAPTURE_SECRET_NAMES.session]: sessionSecret,
      [CAPTURE_SECRET_NAMES.indexed]: indexedSecret,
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

    if (capture.timedOut)
      fail("capture_timeout", "the connect capture reached its deadline");
    if (capture.overflow)
      fail("capture_output", "the connect capture exceeded its output limit");
    if (capture.code !== 0)
      fail("capture_failed", "the connect capture exited unsuccessfully");

    let evidence;
    try {
      evidence = JSON.parse(capture.stdout);
    } catch {
      fail(
        "capture_evidence",
        "the connect capture did not return JSON evidence",
      );
    }
    const inspected = inspectEvidence({
      evidence,
      cookieName,
      sessionStorageKey,
      appUrl,
      cookieSecret,
      sessionSecret,
      indexedSecret,
    });
    const scan = scanForSecrets({
      texts: [
        ["scenario.json", built.scenarioText],
        ["capture.json", capture.stdout],
        ["capture.stderr.log", capture.stderr],
      ],
      values,
    });
    if (!scan.clean)
      fail("secret_leak", "capture artifacts contain session values");

    const sameContext = await checkSameContext({
      connection,
      launched,
      endpoint: launched.endpoint,
      targetId: launched.targetId,
      appUrl,
      cookieName,
      sessionStorageKey,
      indexedDb,
      cookieSecret,
      sessionSecret,
      indexedSecret,
    });
    connection = sameContext.connection;

    report = {
      schema: "rea.spike.studio-headed-connect",
      target_origin: appOrigin,
      browser: {
        executable: browser.path,
        source: browser.source,
        managed: browser.managed,
        headed: launched.headed,
        headless_flag_absent: launched.headlessFlagAbsent,
        display_present: Boolean(
          launched.environment.DISPLAY ?? launched.environment.WAYLAND_DISPLAY,
        ),
        temporary_profile: true,
        target_id: launched.targetId,
      },
      login: {
        cookie: {
          name: inspected.cookie.name,
          http_only: inspected.cookie.http_only,
          secure: inspected.cookie.secure,
          same_site: inspected.cookie.same_site,
        },
        session_storage: true,
        indexed_db: true,
      },
      capture: {
        exit_code: capture.code,
        signal: capture.signal,
        duration_ms: durationMs,
        mode: inspected.browser.mode,
        process_ownership: inspected.browser.process_ownership,
        cleanup: inspected.browser.cleanup,
      },
      screenshot: inspected.screenshot,
      storage: {
        cookie_redacted: true,
        session_storage_redacted: true,
        indexed_db_in_scenario_evidence: false,
      },
      same_context: sameContext.result,
      scan,
      artifacts: {
        output_directory: output,
        scenario: scenarioPath,
        evidence: evidencePath,
        stdout_log: stdoutPath,
        stderr_log: stderrPath,
      },
      limitations: [
        "The login fixture is a local synthetic app; real SSO, MFA and identity-provider flows are not verified.",
        "IndexedDB is not part of the scenario storage evidence contract; the spike reads the record from the same target after the connect capture.",
        "The capture requests a screenshot and declares the synthetic session values as secrets, so the core withholds it.",
        "The browser uses a temporary profile and the connect capture detaches instead of launching or closing a browser.",
        "Headed login requires a graphical local session.",
        "This spike does not integrate with the Studio UI or the MCP contract.",
      ],
    };
  } finally {
    const cleanup = await cleanupBrowser({
      connection,
      launched,
      endpoint: launched?.endpoint,
      profilePath: launched?.profilePath,
    });
    if (report !== undefined) report.cleanup = cleanup;
    else if (!cleanup.ok) {
      // Preserve the primary failure while leaving the retained resources
      // visible to a caller inspecting the temporary profile.
      report = { cleanup };
    }
  }

  return report;
};

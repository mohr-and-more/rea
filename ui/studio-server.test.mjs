import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, test } from "vitest";
import { buildBlueprint } from "./blueprint.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = join(ROOT, "ui", "server.mjs");
const PNG = Buffer.from("rea-test-png");
const PNG_BASE64 = PNG.toString("base64");
// Product limits, kept local so the tests fail if either boundary moves without
// the documented behavior. They are not imported from the server.
const WEB_RUN_LIMIT = 12;
const BLUEPRINT_PACKAGE_LIMIT = 12;
const MAX_WEB_EVIDENCE_BYTES = 16 * 1024 * 1024;

// Fixture ids use the same compact UTC form as the server, so the expected
// timestamps below also exercise the conversion. The newest fixture (day 23)
// sits one day before the test run instead of on a fixed calendar date, so a
// freshly built package always sorts ahead of it and the ordering assertions
// never depend on the machine clock.
const FIXTURE_NEWEST_DAY = 23;
const FIXTURE_DAY_MS = 24 * 60 * 60 * 1000;
const FIXTURE_ANCHOR = Date.now() - FIXTURE_DAY_MS;
const fixtureTimestamp = (day) =>
  new Date(
    FIXTURE_ANCHOR - (FIXTURE_NEWEST_DAY - day) * FIXTURE_DAY_MS,
  ).toISOString();
const fixtureRunId = (day, suffix) =>
  `${fixtureTimestamp(day).replace(/[:.]/g, "-")}-${suffix}`;
const fixturePackageId = (day, suffix) => `bp-${fixtureRunId(day, suffix)}`;

let home;
let studio;

const delay = (milliseconds) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

async function writeExecutable(path, version) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, {
    mode: 0o755,
  });
  await chmod(path, 0o755);
}

async function writeRun(id, evidence) {
  const directory = join(home, "rea-ui", "web", id);
  await mkdir(directory, { recursive: true });
  const body = Buffer.isBuffer(evidence)
    ? evidence
    : typeof evidence === "string"
      ? evidence
      : JSON.stringify(evidence, null, 2);
  await writeFile(join(directory, "capture-evidence.json"), body);
  return directory;
}

/** Valid JSON padded with trailing whitespace to an exact byte size. */
function evidenceFileOfSize(bytes) {
  const json = Buffer.from(
    JSON.stringify({
      capture: {
        steps: [
          {
            step_id: "size",
            action: "goto",
            status: "completed",
            after_url: "https://size.test/",
          },
        ],
      },
    }),
  );
  assert.ok(json.length <= bytes);
  return Buffer.concat([json, Buffer.alloc(bytes - json.length, 0x20)]);
}

async function writePackage(
  id,
  { blueprint, zipName = "example-blueprint.zip", zip } = {},
) {
  const directory = join(home, "rea-artifacts", "blueprints", id);
  await mkdir(directory, { recursive: true });
  if (zip != null) await writeFile(join(directory, zipName), zip);
  if (blueprint !== undefined) {
    await writeFile(
      join(directory, "blueprint.json"),
      typeof blueprint === "string"
        ? blueprint
        : JSON.stringify(blueprint, null, 2),
    );
  }
  return directory;
}

async function prepareBrowserFixtures() {
  // A managed runtime with two versions: the loader must choose the newest,
  // and must also support the older chrome-linux directory layout.
  await writeExecutable(
    join(
      home,
      ".local",
      "share",
      "rea",
      "browser",
      "browsers",
      "chromium-111",
      "chrome-linux64",
      "chrome",
    ),
    "Chromium 111.0.0.0",
  );
  await writeExecutable(
    join(
      home,
      ".local",
      "share",
      "rea",
      "browser",
      "browsers",
      "chromium-123",
      "chrome-linux",
      "chrome",
    ),
    "Chromium 123.0.0.0",
  );
  await mkdir(
    join(
      home,
      ".local",
      "share",
      "rea",
      "browser",
      "usr",
      "lib",
      "x86_64-linux-gnu",
    ),
    { recursive: true },
  );
  await mkdir(
    join(home, ".local", "chromium-deps", "usr", "lib", "x86_64-linux-gnu"),
    { recursive: true },
  );

  await writeExecutable(
    join(home, "tools", "custom-chrome"),
    "Chromium 124.0.0.0",
  );
  await writeFile(join(home, "tools", "not-a-browser"), "no");
  await chmod(join(home, "tools", "not-a-browser"), 0o644);
}

async function prepareWebRunFixtures() {
  const newestRun = fixtureRunId(21, "newest");
  const newestDirectory = await writeRun(newestRun, {
    normalized_result: {
      duration_ms: 1_250,
      browser: { product: "Chromium", version: "123.0.0.0" },
      completeness: { status: "complete" },
      steps: [
        {
          step_id: "open",
          action: "goto",
          status: "completed",
          elapsed_ms: 10,
          after_url: "https://shop.test/",
        },
        {
          step_id: "cart",
          action: "click",
          status: "completed",
          elapsed_ms: 20,
          after_url: { url: "https://shop.test/cart" },
        },
        {
          step_id: "shot",
          action: "screenshot",
          status: "completed",
          elapsed_ms: 30,
          after_url: { url: "https://shop.test/cart" },
          artifacts: {
            screenshot: {
              state: "captured",
              value: {
                data_base64: PNG_BASE64,
                sha256: "a".repeat(64),
                bytes: PNG.length,
                media_type: "image/png",
              },
            },
          },
        },
      ],
      events: {
        items: [
          { transaction_id: "request-1" },
          { transaction_id: "request-1" },
          { transaction_id: "request-2" },
          { transaction_id: null },
        ],
      },
    },
  });
  await writeFile(
    join(newestDirectory, "analysis-evidence.json"),
    JSON.stringify({ status: "analyzed" }),
  );
  await mkdir(join(newestDirectory, "scripts", "nested"), { recursive: true });
  await writeFile(
    join(newestDirectory, "scripts", "analysis-input.json"),
    JSON.stringify({ url: "https://shop.test/" }),
  );
  await writeFile(
    join(newestDirectory, "scripts", "nested", "source.txt"),
    "source",
  );

  const fallbackRun = fixtureRunId(20, "fallback");
  await writeRun(fallbackRun, {
    capture: {
      duration_ms: 42,
      completeness: { status: "partial" },
      steps: [
        {
          step_id: "only",
          action: "goto",
          status: "failed",
          elapsed_ms: 4.5,
          after_url: "https://legacy.test/",
        },
      ],
    },
  });

  await writeRun(fixtureRunId(19, "broken"), "{");
  await mkdir(join(home, "rea-ui", "web", fixtureRunId(18, "empty")), {
    recursive: true,
  });
  await writeRun("notes-not-a-run", {
    capture: { steps: [] },
  });
  await writeFile(
    join(home, "rea-ui", "web", fixtureRunId(16, "file")),
    JSON.stringify({ capture: { steps: [] } }),
  );

  return { newestRun, newestDirectory, fallbackRun };
}

async function prepareBlueprintPackageFixtures() {
  const fullPackage = fixturePackageId(21, "full");
  const fullDirectory = await writePackage(fullPackage, {
    blueprint: {
      target: { name: "Shop", url: "https://shop.test/", kind: "web" },
      coverage: { status: "open", ratio: 0.75, open_points: 3 },
      ceiling: { ceiling: "executed" },
    },
    zip: Buffer.from("shop package"),
  });
  const legacyPackage = fixturePackageId(20, "legacy");
  await writePackage(legacyPackage, {
    blueprint: {
      coverage: { status: "open", ratio: 0.5, open_points: ["one", "two"] },
    },
    zipName: "legacy-blueprint.zip",
    zip: Buffer.from("legacy package"),
  });
  const gapPackage = fixturePackageId(19, "gap");
  await writePackage(gapPackage, {
    blueprint: { closure: { gap: 2 } },
    zipName: "gap-blueprint.zip",
    zip: Buffer.from("gap package"),
  });
  const brokenPackage = fixturePackageId(18, "broken");
  await writePackage(brokenPackage, {
    blueprint: "{",
    zipName: "broken-blueprint.zip",
    zip: Buffer.from("broken package"),
  });
  const unlabeledPackage = fixturePackageId(17, "unlabeled");
  await writePackage(unlabeledPackage, {
    zipName: "unlabeled-blueprint.zip",
    zip: Buffer.from("unlabeled package"),
  });
  await writePackage(fixturePackageId(23, "empty"), {
    blueprint: {},
    zip: Buffer.alloc(0),
  });
  await writePackage(fixturePackageId(22, "nozip"), {
    blueprint: {},
    zip: null,
  });
  // Five named packages plus these fillers reach the list limit; the last one
  // is old enough that the cap must exclude it.
  const extraPackages = [];
  for (let index = 1; index <= 8; index += 1) {
    const id = fixturePackageId(17 - index, `extra-${index}`);
    extraPackages.push(id);
    await writePackage(id, {
      zipName: `extra-${index}-blueprint.zip`,
      zip: Buffer.from(`extra package ${index}`),
    });
  }
  await mkdir(join(home, "rea-artifacts", "blueprints", "not-a-package"), {
    recursive: true,
  });
  await writeFile(
    join(home, "rea-artifacts", "blueprints", fixturePackageId(24, "file")),
    "not a directory",
  );

  return {
    fullPackage,
    fullDirectory,
    legacyPackage,
    gapPackage,
    brokenPackage,
    unlabeledPackage,
    extraPackages,
  };
}

async function prepareSharedToolchainFixture() {
  const shared = join(home, ".local", "share", "rea");
  const jdk = join(shared, "toolchain", "jdk");
  const ghidra = join(shared, "toolchain", "ghidra");
  const jadxJar = join(shared, "android", "jadx-headless-mcp-0.8.0-all.jar");
  const apktool = join(shared, "toolchain", "apktool", "apktool");
  await writeExecutable(join(jdk, "bin", "java"), "openjdk 25");
  await writeExecutable(join(ghidra, "support", "analyzeHeadless"), "12.2");
  await mkdir(dirname(jadxJar), { recursive: true });
  await writeFile(jadxJar, "jadx jar");
  await writeExecutable(apktool, "3.0.3");
  return { jdk, ghidra, jadxJar, apktool };
}

async function writeEnvironmentDoctorFixture(name) {
  const fakeRea = join(home, "bin", name);
  await writeFile(
    fakeRea,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  printf '%s\\n' '7.2.0'
  exit 0
fi
if [ "$1" = "doctor" ]; then
  printf '{"healthy":true,"environment_healthy":true,"checks":[{"name":"env","ok":true,"classification":"informational","detail":"%s|%s|%s|%s|%s"}]}\\n' "$JAVA_HOME" "$GHIDRA_INSTALL_DIR" "$REA_JADX_MCP_JAR" "$REA_APKTOOL_COMMAND" "$PATH"
  exit 0
fi
if [ "$1" = "inspect-apktool-client" ]; then
  printf '%s\\n' '{"client":{"apktool_version":"3.0.3"}}'
  exit 0
fi
printf '%s\\n' '{}'
`,
    { mode: 0o755 },
  );
  await chmod(fakeRea, 0o755);
  return fakeRea;
}

async function prepareFixtures() {
  home = await mkdtemp(join(tmpdir(), "rea-studio-"));
  await mkdir(join(home, "bin"), { recursive: true });
  await prepareBrowserFixtures();
  const runs = await prepareWebRunFixtures();
  const packages = await prepareBlueprintPackageFixtures();
  return { ...runs, ...packages };
}

function collectChildOutput(child) {
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return {
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
  };
}

async function startStudio(port, envOverrides = {}) {
  const child = spawn(process.execPath, [SERVER, "--no-open"], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      REA_UI_PORT: String(port),
      REA_UI_HOST: "127.0.0.1",
      REA_UI_LOCAL: "1",
      REA_UI_TOKEN: "",
      REA_BROWSER_EXECUTABLE: "",
      PREFIX: "",
      TERMUX_PREFIX: "",
      TERMUX_VERSION: "",
      PATH: join(home, "bin"),
      ...envOverrides,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = collectChildOutput(child);
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${baseUrl}/api/web/runs`);
      if (response.ok) {
        await response.arrayBuffer();
        return { child, baseUrl };
      }
    } catch {
      // The listening socket may not be ready yet.
    }
    await delay(50);
  }
  child.kill("SIGKILL");
  throw new Error(
    `Studio did not start (exit ${child.exitCode ?? "running"}).\nstdout:\n${output.stdout}\nstderr:\n${output.stderr}`,
  );
}

async function stopStudio(instance = studio) {
  if (!instance) return;
  const { child } = instance;
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await Promise.race([exited, delay(3_000)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await Promise.race([once(child, "exit"), delay(1_000)]);
    }
  }
  if (instance === studio) studio = null;
}

async function getJson(pathname) {
  const response = await fetch(`${studio.baseUrl}${pathname}`);
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return JSON.parse(text);
}

async function runBrowserRuntimeProbe() {
  const moduleUrl = pathToFileURL(join(ROOT, "ui", "browser-runtime.mjs")).href;
  const code = `
    import { browserLibraryDirectories, applyBrowserRuntimeEnvironment } from ${JSON.stringify(moduleUrl)};
    const env = { LD_LIBRARY_PATH: "/existing/lib" };
    const directories = browserLibraryDirectories();
    applyBrowserRuntimeEnvironment(env);
    const once = env.LD_LIBRARY_PATH;
    applyBrowserRuntimeEnvironment(env);
    console.log(JSON.stringify({ directories, once, twice: env.LD_LIBRARY_PATH }));
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      NODE_OPTIONS: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = collectChildOutput(child);
  const [exitCode] = await once(child, "close");
  assert.equal(exitCode, 0, output.stderr);
  return JSON.parse(output.stdout);
}

const describePosix = process.platform === "win32" ? describe.skip : describe;

describePosix("Studio server browser and artifact lists", () => {
  let fixtures;

  beforeAll(async () => {
    fixtures = await prepareFixtures();
    studio = await startStudio(await freePort());
  });

  afterAll(async () => {
    await stopStudio();
    await rm(home, { recursive: true, force: true });
  });

  test("serves the Studio shell without allowing caches", async () => {
    const entries = [
      ["/", "text/html; charset=utf-8"],
      ["/app.js", "text/javascript; charset=utf-8"],
      ["/styles.css", "text/css; charset=utf-8"],
    ];
    for (const [pathname, contentType] of entries) {
      const response = await fetch(`${studio.baseUrl}${pathname}`);
      const body = await response.text();
      assert.equal(response.status, 200, pathname);
      assert.equal(response.headers.get("cache-control"), "no-store", pathname);
      assert.equal(response.headers.get("content-type"), contentType, pathname);
      assert.equal(body.length > 0, true, pathname);
    }
  });

  test("reports the unscoped doctor checks in the status payload", async () => {
    // A fixture launcher keeps this contract test independent of the compiled
    // REA runtime: doctor emits audit-wide `checks` only, exits 1 when a
    // check is unhealthy while still printing valid JSON, and adds
    // registration rows plus Ghidra detail rows that the Studio status must
    // filter out.
    const doctorReport = {
      healthy: false,
      environment_healthy: false,
      checks: [
        {
          name: "node",
          ok: true,
          classification: "required",
          detail: "22.0.0",
        },
        {
          name: "ghidra",
          ok: false,
          classification: "optional",
          detail: "Ghidra fehlt",
          remediation: "Installiere Ghidra.",
        },
        {
          name: "ghidra-version",
          ok: true,
          classification: "optional",
          detail: "12.2",
        },
        {
          name: "registration:opencode",
          ok: false,
          classification: "optional",
          detail: "stale",
        },
        {
          name: "registration_environment:opencode",
          ok: true,
          classification: "informational",
          detail: "environment differs",
        },
      ],
    };
    const fakeRea = join(home, "bin", "rea-status-fixture");
    await writeFile(
      fakeRea,
      `#!/bin/sh
if [ "$1" = "--version" ]; then
  printf '%s\\n' '7.2.0'
  exit 0
fi
if [ "$1" = "doctor" ]; then
  printf '%s\\n' '${JSON.stringify(doctorReport)}'
  exit 1
fi
printf '%s\\n' '{}'
`,
      { mode: 0o755 },
    );
    await chmod(fakeRea, 0o755);
    const local = await startStudio(await freePort(), {
      REA_UI_LOCAL: "",
      REA_BIN: fakeRea,
    });
    try {
      const response = await fetch(`${local.baseUrl}/api/status?refresh=1`);
      const text = await response.text();
      assert.equal(response.status, 200, text);
      const status = JSON.parse(text);
      assert.equal(status.version, "7.2.0");
      assert.equal(status.doctorError, null);
      assert.equal(status.healthy, false);
      assert.equal(status.environmentHealthy, false);
      assert.deepEqual(status.checks, [
        {
          name: "node",
          ok: true,
          classification: "required",
          detail: "22.0.0",
          remediation: null,
        },
        {
          name: "ghidra",
          ok: false,
          classification: "optional",
          detail: "Ghidra fehlt",
          remediation: "Installiere Ghidra.",
        },
      ]);
    } finally {
      await stopStudio(local);
    }
  });

  test("folds a failing Ghidra detail check into the Ghidra status row", async () => {
    // Doctor can report the top-level Ghidra check as configured while a
    // detail check such as ghidra-java fails. The Studio must not show a
    // green Ghidra row in that case.
    const doctorReport = {
      healthy: false,
      environment_healthy: false,
      checks: [
        {
          name: "ghidra",
          ok: true,
          classification: "healthy",
          detail: "/opt/ghidra",
        },
        {
          name: "ghidra-version",
          ok: true,
          classification: "healthy",
          detail: "12.2",
        },
        {
          name: "ghidra-java",
          ok: false,
          classification: "missing_analysis_engine",
          detail: "Java 25 or newer is required.",
          remediation: "Install a 64-bit JDK 25 or newer.",
        },
      ],
    };
    const fakeRea = join(home, "bin", "rea-ghidra-fixture");
    await writeFile(
      fakeRea,
      `#!/bin/sh
if [ "$1" = "--version" ]; then
  printf '%s\\n' '7.2.0'
  exit 0
fi
if [ "$1" = "doctor" ]; then
  printf '%s\\n' '${JSON.stringify(doctorReport)}'
  exit 1
fi
printf '%s\\n' '{}'
`,
      { mode: 0o755 },
    );
    await chmod(fakeRea, 0o755);
    const local = await startStudio(await freePort(), {
      REA_UI_LOCAL: "",
      REA_BIN: fakeRea,
    });
    try {
      const response = await fetch(`${local.baseUrl}/api/status?refresh=1`);
      const text = await response.text();
      assert.equal(response.status, 200, text);
      const status = JSON.parse(text);
      assert.equal(status.doctorError, null);
      assert.deepEqual(status.checks, [
        {
          name: "ghidra",
          ok: false,
          classification: "missing_analysis_engine",
          detail: "Java 25 or newer is required.",
          remediation: "Install a 64-bit JDK 25 or newer.",
        },
      ]);
    } finally {
      await stopStudio(local);
    }
  });

  test("discovers shared tools in ~/.local/share/rea without repo toolchain links", async () => {
    // The shared per-user directory is the normal home of the tools. A fresh
    // checkout must find them there without links in `artifacts/toolchain`.
    const tools = await prepareSharedToolchainFixture();
    const fakeRea = await writeEnvironmentDoctorFixture(
      "rea-toolchain-fixture",
    );
    const local = await startStudio(await freePort(), {
      REA_UI_LOCAL: "",
      REA_BIN: fakeRea,
      JAVA_HOME: "",
      GHIDRA_INSTALL_DIR: "",
      REA_JADX_MCP_JAR: "",
      REA_APKTOOL_COMMAND: "",
    });
    try {
      const response = await fetch(`${local.baseUrl}/api/status?refresh=1`);
      const status = await response.json();
      const detail = status.checks.find(
        (check) => check.name === "env",
      )?.detail;
      assert.equal(typeof detail, "string");
      const [javaHome, ghidra, jadxJar, apktool, path] = detail.split("|");
      assert.equal(javaHome, tools.jdk);
      assert.equal(ghidra, tools.ghidra);
      assert.equal(jadxJar, tools.jadxJar);
      assert.equal(apktool, tools.apktool);
      assert.equal(path.split(":").includes(join(tools.jdk, "bin")), true);

      const preflightResponse = await fetch(
        `${local.baseUrl}/api/preflight?refresh=1`,
      );
      const preflight = await preflightResponse.json();
      assert.equal(preflightResponse.status, 200);
      assert.equal(preflight.apktool.ok, true);
      assert.equal(preflight.apktool.detail, "apktool 3.0.3");
    } finally {
      await stopStudio(local);
    }
  });

  test("keeps explicit tool paths over discovered shared tools", async () => {
    await prepareSharedToolchainFixture();
    const fakeRea = await writeEnvironmentDoctorFixture("rea-env-fixture");
    const explicit = {
      JAVA_HOME: join(home, "custom", "jdk"),
      GHIDRA_INSTALL_DIR: join(home, "custom", "ghidra"),
      REA_JADX_MCP_JAR: join(home, "custom", "jadx.jar"),
      REA_APKTOOL_COMMAND: join(home, "custom", "apktool"),
    };
    const local = await startStudio(await freePort(), {
      REA_UI_LOCAL: "",
      REA_BIN: fakeRea,
      ...explicit,
    });
    try {
      const response = await fetch(`${local.baseUrl}/api/status?refresh=1`);
      const status = await response.json();
      const detail =
        status.checks.find((check) => check.name === "env")?.detail ?? "";
      const [javaHome, ghidra, jadxJar, apktool] = detail.split("|");
      assert.equal(javaHome, explicit.JAVA_HOME);
      assert.equal(ghidra, explicit.GHIDRA_INSTALL_DIR);
      assert.equal(jadxJar, explicit.REA_JADX_MCP_JAR);
      assert.equal(apktool, explicit.REA_APKTOOL_COMMAND);
    } finally {
      await stopStudio(local);
    }
  });

  test("finds the newest managed browser and the configured library roots", async () => {
    const payload = await getJson("/api/web/preflight");
    assert.equal(payload.browser.ok, true);
    assert.equal(payload.browser.source, "Verwalteter Browser");
    assert.equal(payload.browser.version, "Chromium 123.0.0.0");
    assert.equal(
      payload.browser.path,
      join(
        home,
        ".local",
        "share",
        "rea",
        "browser",
        "browsers",
        "chromium-123",
        "chrome-linux",
        "chrome",
      ),
    );

    const probe = await runBrowserRuntimeProbe();
    assert.deepEqual(probe.directories, [
      join(
        home,
        ".local",
        "share",
        "rea",
        "browser",
        "usr",
        "lib",
        "x86_64-linux-gnu",
      ),
      join(home, ".local", "chromium-deps", "usr", "lib", "x86_64-linux-gnu"),
    ]);
    assert.equal(probe.once, `${probe.directories.join(":")}:/existing/lib`);
    assert.equal(probe.twice, probe.once);
  });

  test("accepts an explicit browser and rejects unusable paths", async () => {
    const explicit = join(home, "tools", "custom-chrome");
    const accepted = await getJson(
      `/api/web/preflight?path=${encodeURIComponent(explicit)}`,
    );
    assert.equal(accepted.browser.ok, true);
    assert.equal(accepted.browser.source, "Eigener Pfad");
    assert.equal(accepted.browser.version, "Chromium 124.0.0.0");
    assert.equal(accepted.browser.path, resolve(explicit));

    const relative = await getJson("/api/web/preflight?path=relative/chrome");
    assert.equal(relative.browser.ok, false);
    assert.equal(
      relative.browser.detail,
      "Der Browser-Pfad muss absolut sein.",
    );

    const notExecutable = join(home, "tools", "not-a-browser");
    const rejected = await getJson(
      `/api/web/preflight?path=${encodeURIComponent(notExecutable)}`,
    );
    assert.equal(rejected.browser.ok, false);
    assert.equal(
      rejected.browser.detail,
      `Der angegebene Browser ist nicht ausführbar: ${notExecutable}`,
    );
  });

  test("lists recent web runs with their captured details", async () => {
    const { runs } = await getJson("/api/web/runs");
    assert.deepEqual(
      runs.map((run) => run.id),
      [fixtures.newestRun, fixtures.fallbackRun],
    );

    const newest = runs[0];
    assert.equal(newest.startedAt, fixtureTimestamp(21));
    assert.equal(newest.url, "https://shop.test/");
    assert.equal(newest.finalUrl, "https://shop.test/cart");
    assert.deepEqual(newest.landing, {
      startUrl: "https://shop.test/",
      finalUrl: "https://shop.test/cart",
      redirected: false,
      authWall: false,
    });
    assert.equal(newest.durationMs, 1_250);
    assert.equal(newest.browser, "Chromium 123.0.0.0");
    assert.equal(newest.completeness, "complete");
    assert.deepEqual(newest.steps, [
      {
        step_id: "open",
        action: "goto",
        status: "completed",
        elapsed_ms: 10,
      },
      {
        step_id: "cart",
        action: "click",
        status: "completed",
        elapsed_ms: 20,
      },
      {
        step_id: "shot",
        action: "screenshot",
        status: "completed",
        elapsed_ms: 30,
      },
    ]);
    assert.equal(newest.completed, true);
    assert.equal(
      newest.evidence,
      join(fixtures.newestDirectory, "capture-evidence.json"),
    );
    assert.equal(
      newest.scenario,
      join(fixtures.newestDirectory, "scenario.json"),
    );
    assert.equal(
      newest.analysis,
      join(fixtures.newestDirectory, "analysis-evidence.json"),
    );
    assert.equal(newest.scripts, join(fixtures.newestDirectory, "scripts"));
    assert.equal(
      newest.analysisInput,
      join(fixtures.newestDirectory, "scripts", "analysis-input.json"),
    );
    assert.equal(newest.scriptCount, 2);
    assert.equal(newest.networkTransactions, 2);
    assert.deepEqual(newest.screenshot, {
      url: `/api/web/screenshot?path=${encodeURIComponent(
        join(fixtures.newestDirectory, "capture-evidence.json"),
      )}`,
      sha256: "a".repeat(64),
      bytes: PNG.length,
      mediaType: "image/png",
    });

    const fallback = runs[1];
    assert.equal(fallback.startedAt, fixtureTimestamp(20));
    assert.equal(fallback.url, "https://legacy.test/");
    assert.equal(fallback.finalUrl, "https://legacy.test/");
    assert.equal(fallback.durationMs, 42);
    assert.equal(fallback.browser, null);
    assert.equal(fallback.completeness, "partial");
    assert.deepEqual(fallback.steps, [
      {
        step_id: "only",
        action: "goto",
        status: "failed",
        elapsed_ms: null,
      },
    ]);
    assert.equal(fallback.completed, false);
    assert.equal(fallback.screenshot, null);
    assert.equal(fallback.analysis, null);
    assert.equal(fallback.scripts, null);
    assert.equal(fallback.analysisInput, null);
    assert.equal(fallback.scriptCount, 0);
    assert.equal(fallback.networkTransactions, 0);
  });

  test("caps the web run list at the 12 newest entries", async () => {
    // One minute apart and newer than every fixture, so the cap test also
    // holds regardless of the system clock.
    const ids = Array.from({ length: WEB_RUN_LIMIT + 1 }, (_, offset) => {
      const index = offset + 1;
      const stamp = new Date(FIXTURE_ANCHOR + index * 60_000)
        .toISOString()
        .replace(/[:.]/g, "-");
      return `${stamp}-limit-${String(index).padStart(2, "0")}`;
    });
    const created = [];
    try {
      for (const [offset, id] of ids.entries()) {
        created.push(
          await writeRun(id, {
            capture: {
              steps: [
                {
                  step_id: id,
                  action: "goto",
                  status: "completed",
                  after_url: `https://limit-${offset + 1}.test/`,
                },
              ],
            },
          }),
        );
      }

      const { runs } = await getJson("/api/web/runs");
      assert.equal(runs.length, WEB_RUN_LIMIT);
      assert.deepEqual(
        runs.map((run) => run.id),
        ids.slice(-WEB_RUN_LIMIT).reverse(),
      );
      // The 13th created run is real and readable; only the list cap excludes it.
      await stat(join(created[0], "capture-evidence.json"));
    } finally {
      await Promise.all(
        created.map((directory) =>
          rm(directory, { recursive: true, force: true }),
        ),
      );
    }
  });

  test("accepts evidence at 16 MiB and skips evidence above it", async () => {
    const atLimitId = `${new Date(FIXTURE_ANCHOR + 30 * 60_000)
      .toISOString()
      .replace(/[:.]/g, "-")}-at-limit`;
    const overLimitId = `${new Date(FIXTURE_ANCHOR + 31 * 60_000)
      .toISOString()
      .replace(/[:.]/g, "-")}-over-limit`;
    const created = [];
    try {
      created.push(
        await writeRun(atLimitId, evidenceFileOfSize(MAX_WEB_EVIDENCE_BYTES)),
      );
      const overLimitEvidence = evidenceFileOfSize(MAX_WEB_EVIDENCE_BYTES + 1);
      // The fixture is valid JSON; only its size excludes it from the list.
      assert.doesNotThrow(() => JSON.parse(overLimitEvidence.toString("utf8")));
      created.push(await writeRun(overLimitId, overLimitEvidence));

      assert.equal(
        (await stat(join(created[0], "capture-evidence.json"))).size,
        MAX_WEB_EVIDENCE_BYTES,
      );
      assert.equal(
        (await stat(join(created[1], "capture-evidence.json"))).size,
        MAX_WEB_EVIDENCE_BYTES + 1,
      );

      const { runs } = await getJson("/api/web/runs");
      const ids = runs.map((run) => run.id);
      assert.equal(ids.includes(atLimitId), true);
      assert.equal(ids.includes(overLimitId), false);

      // The at-limit run is parsed, not merely counted.
      const atLimit = runs.find((run) => run.id === atLimitId);
      assert.equal(atLimit.url, "https://size.test/");
      assert.equal(atLimit.completed, true);
    } finally {
      await Promise.all(
        created.map((directory) =>
          rm(directory, { recursive: true, force: true }),
        ),
      );
    }
  });

  test("lists finished blueprint packages and skips incomplete builds", async () => {
    const { packages } = await getJson("/api/blueprint/packages");
    assert.equal(packages.length, BLUEPRINT_PACKAGE_LIMIT);
    assert.deepEqual(
      packages.map((entry) => entry.id),
      [
        fixtures.fullPackage,
        fixtures.legacyPackage,
        fixtures.gapPackage,
        fixtures.brokenPackage,
        fixtures.unlabeledPackage,
        ...fixtures.extraPackages.slice(0, -1),
      ],
    );

    const full = packages[0];
    assert.equal(full.target, "Shop");
    assert.equal(full.url, "https://shop.test/");
    assert.equal(full.kind, "web");
    assert.equal(full.createdAt, fixtureTimestamp(21));
    assert.equal(full.zipBytes, Buffer.byteLength("shop package"));
    assert.deepEqual(full.coverage, {
      status: "open",
      ratio: 0.75,
      openPoints: 3,
    });
    assert.equal(full.ceiling, "executed");
    const download = new URL(full.downloadUrl, studio.baseUrl);
    assert.equal(download.pathname, "/api/blueprint/download");
    assert.equal(download.searchParams.get("download"), "1");
    assert.equal(
      download.searchParams.get("path"),
      join(fixtures.fullDirectory, "example-blueprint.zip"),
    );

    assert.deepEqual(packages[1].coverage, {
      status: "open",
      ratio: 0.5,
      openPoints: 2,
    });
    assert.equal(packages[1].target, "legacy");
    assert.equal(packages[1].url, null);
    assert.equal(packages[1].kind, null);
    assert.deepEqual(packages[2].coverage, {
      status: null,
      ratio: null,
      openPoints: 2,
    });
    assert.equal(packages[2].target, "gap");
    assert.equal(packages[3].target, "broken");
    assert.deepEqual(packages[3].coverage, {
      status: null,
      ratio: null,
      openPoints: null,
    });
    assert.equal(packages[4].target, "unlabeled");
    assert.equal(packages[4].ceiling, null);
    assert.equal(packages.at(-1).id, fixtures.extraPackages.at(-2));
  });

  test("lists a freshly built package first with its creation time and download", async () => {
    // Build into the Studio's artifact root so the package is discovered by
    // the same directory scan the browser list uses after a reload. The real
    // compiler supplies the directory id, the zip and its blueprint.json.
    const result = await buildBlueprint({
      kind: "web",
      target: "https://shop.test/",
      input: {
        web: {
          capture: join(
            ROOT,
            "ui",
            "blueprint",
            "corpus",
            "web-fixture",
            "blueprint",
            "capture.json",
          ),
        },
      },
      artifactsDir: join(home, "rea-artifacts"),
      includeSources: false,
      reaVersion: "studio-test",
      onProgress: () => {},
    });

    const { packages } = await getJson("/api/blueprint/packages");
    assert.equal(packages[0].id, result.id);
    assert.equal(packages[0].target, result.target);
    assert.equal(packages[0].kind, "web");
    assert.equal(packages[0].zipBytes, (await stat(result.zipPath)).size);
    assert.equal(packages[0].ceiling, "executed");

    // The list converts the compact UTC directory stamp back to ISO-8601.
    const stamp = /^bp-(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(
      result.id,
    );
    assert.ok(stamp, `unexpected package id ${result.id}`);
    assert.equal(
      packages[0].createdAt,
      `${stamp[1]}:${stamp[2]}:${stamp[3]}.${stamp[4]}Z`,
    );

    const download = new URL(packages[0].downloadUrl, studio.baseUrl);
    assert.equal(download.pathname, "/api/blueprint/download");
    assert.equal(download.searchParams.get("download"), "1");
    assert.equal(download.searchParams.get("path"), result.zipPath);

    const response = await fetch(download);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/zip");
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.length, packages[0].zipBytes);
    assert.equal(bytes.subarray(0, 2).toString("latin1"), "PK");
    assert.equal(bytes.equals(await readFile(result.zipPath)), true);
  }, 60_000);
});

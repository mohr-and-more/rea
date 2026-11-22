import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, describe, test } from "vitest";

import { Bundle } from "./blueprint-zip.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "rea-browser-setup.mjs");
const describePosix = process.platform === "win32" ? describe.skip : describe;

const delay = (milliseconds) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));

async function writeExecutable(path, contents) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents, { mode: 0o755 });
  await chmod(path, 0o755);
}

async function exists(path) {
  return (await stat(path).catch(() => null)) !== null;
}

/** A complete Playwright archive for one managed executable. */
function archive(files) {
  const bundle = new Bundle();
  for (const [name, contents] of Object.entries(files)) {
    bundle.addData(name, contents);
  }
  return bundle.toBuffer(new Date("2026-11-21T00:00:00.000Z"));
}

const COMPLETE_ARCHIVES = new Map([
  [
    "chrome-linux64.zip",
    archive({
      "chrome-linux64/chrome": "#!/bin/sh\nprintf 'Chromium 2.0.0\\n'\n",
    }),
  ],
  [
    "chrome-headless-shell-linux64.zip",
    archive({
      "chrome-headless-shell-linux64/chrome-headless-shell":
        "#!/bin/sh\nprintf 'Headless Shell 2.0.0\\n'\n",
    }),
  ],
  [
    "ffmpeg-linux.zip",
    archive({
      "ffmpeg-linux": "#!/bin/sh\nprintf 'ffmpeg 2.0.0\\n'\n",
    }),
  ],
]);

async function chromiumVersionNames(profile) {
  const entries = await readdir(join(profile.browser, "browsers"), {
    withFileTypes: true,
  }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory() && /^chromium-\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

async function stopSetup(setup) {
  const { child } = setup;
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await once(child, "close");
  }
  if (processGroupAlive(child.pid)) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The group exited between the check and the signal.
    }
  }
}

function downloadEnvironment(download) {
  const endpoint = `http://127.0.0.1:${download.port}`;
  return {
    PLAYWRIGHT_DOWNLOAD_HOST: endpoint,
    PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST: endpoint,
    NO_PROXY: "127.0.0.1,localhost",
  };
}

/**
 * Starts a browser-only setup against the stalled archive server, lets the
 * caller seed the browser directory while the download is in flight, then
 * aborts the setup's process group with SIGTERM.
 */
async function abortDuringChromiumDownload({
  profile,
  port,
  download,
  whileDownloading,
}) {
  const setup = startSetup(profile, port, {
    args: ["--json", "--browser-only"],
    env: downloadEnvironment(download),
    detached: true,
  });
  try {
    const requested = await waitFor(() => download.requests.length > 0);
    assert.equal(requested, true, setup.output().stderr);
    assert.match(download.requests[0], /^\/builds\/cft\/.+\/.+\.zip$/);

    const downloadStarted = await waitFor(async () => {
      const entries = await readdir(join(profile.root, "tmp")).catch(() => []);
      return entries.some((name) => name.startsWith("playwright-download-"));
    });
    assert.equal(downloadStarted, true, setup.output().stderr);

    await whileDownloading?.();

    setup.child.kill("SIGTERM");
    const [code, signal] = await once(setup.child, "close");
    assert.equal(signal, "SIGTERM");
    assert.notEqual(code, 0);
    assert.equal(
      await waitFor(() => !processGroupAlive(setup.child.pid)),
      true,
      "an orphaned setup or Playwright download process survived",
    );
  } finally {
    await stopSetup(setup);
  }
}

async function prepareProfile({ withBrowser = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), "rea-browser-setup-"));
  const home = join(root, "home");
  const browser = join(root, "browser");
  const bin = join(root, "bin");
  const mirror = join(root, "mirror");
  const ubuntu = join(mirror, "ubuntu");
  const browsers = join(browser, "browsers");
  const browserDirectory = join(browsers, "chromium-1");
  const chrome = join(browserDirectory, "chrome-linux64", "chrome");
  const fontDirectory = join(
    browser,
    "usr",
    "share",
    "fonts",
    "truetype",
    "dejavu",
  );

  if (withBrowser) {
    await writeExecutable(chrome, "#!/bin/sh\nprintf 'Chromium 1.0.0\\n'\n");
    await writeFile(join(browserDirectory, "INSTALLATION_COMPLETE"), "");
  }
  await mkdir(fontDirectory, { recursive: true });
  await writeFile(join(fontDirectory, "DejaVuSans.ttf"), "font");

  await writeExecutable(
    join(bin, "ldd"),
    `#!/bin/sh
dir=\${LD_LIBRARY_PATH%%:*}
if [ -f "$dir/libmissing.so.1" ]; then
  printf 'libmissing.so.1 => %s/libmissing.so.1\\n' "$dir"
else
  printf 'libmissing.so.1 => not found\\n'
fi
`,
  );
  await writeExecutable(
    join(bin, "dpkg-deb"),
    `#!/bin/sh
[ "$1" = "-x" ] || exit 2
mkdir -p "$3/usr/lib/x86_64-linux-gnu"
: > "$3/usr/lib/x86_64-linux-gnu/libmissing.so.1"
`,
  );

  await mkdir(join(ubuntu, "dists", "noble", "main", "binary-amd64"), {
    recursive: true,
  });
  await writeFile(
    join(ubuntu, "dists", "noble", "Contents-amd64.gz"),
    gzipSync("usr/lib/x86_64-linux-gnu/libmissing.so.1\tmain/libmissing1\n"),
  );
  await writeFile(
    join(ubuntu, "dists", "noble", "main", "binary-amd64", "Packages.gz"),
    gzipSync(
      "Package: libmissing1\nFilename: pool/main/libmissing1/libmissing1_1.0_amd64.deb\n\n",
    ),
  );
  await mkdir(join(ubuntu, "pool", "main", "libmissing1"), {
    recursive: true,
  });
  await writeFile(
    join(ubuntu, "pool", "main", "libmissing1", "libmissing1_1.0_amd64.deb"),
    "fake deb",
  );
  await mkdir(home, { recursive: true });
  await mkdir(join(root, "tmp"), { recursive: true });
  return { root, home, browser, bin, mirror, ubuntu, chrome, fontDirectory };
}

function setupEnvironment(profile, port, extraEnv = {}) {
  return {
    ...process.env,
    HOME: profile.home,
    USERPROFILE: profile.home,
    TMPDIR: join(profile.root, "tmp"),
    REA_BROWSER_HOME: profile.browser,
    REA_UBUNTU_MIRROR: `http://127.0.0.1:${port}/ubuntu`,
    PATH: `${profile.bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    NODE_OPTIONS: "",
    ...extraEnv,
  };
}

function startSetup(
  profile,
  port,
  { args = ["--json"], env = {}, detached = false } = {},
) {
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    env: setupEnvironment(profile, port, env),
    detached,
    stdio: ["ignore", "pipe", "pipe"],
  });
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
    child,
    output: () => ({ stdout, stderr }),
  };
}

async function runSetup(profile, port, options) {
  const setup = startSetup(profile, port, options);
  const [code] = await once(setup.child, "close");
  return { code, ...setup.output() };
}

function parseSetupJson(output) {
  const start = output.indexOf("{");
  assert.notEqual(start, -1, output);
  return JSON.parse(output.slice(start));
}

async function startMirror(profile) {
  let slow = false;
  const requests = [];
  const server = createServer((request, response) => {
    const pathname = decodeURIComponent(
      new URL(request.url || "/", "http://127.0.0.1").pathname,
    );
    requests.push(pathname);
    if (slow && pathname.endsWith("/Contents-amd64.gz")) {
      response.writeHead(200, { "content-type": "application/gzip" });
      response.write("partial gzip body\n");
      const timer = setInterval(() => response.write("still partial\n"), 100);
      const stop = () => clearInterval(timer);
      request.on("close", stop);
      response.on("close", stop);
      return;
    }
    try {
      const body = readFileSync(
        join(profile.mirror, pathname.replace(/^\//, "")),
      );
      response.writeHead(200, { "content-length": body.length });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: server.address().port,
    requests,
    setSlow(value) {
      slow = value;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolvePromise) => server.close(resolvePromise));
    },
  };
}

async function startDownloadServer() {
  const requests = [];
  let complete = false;
  const server = createServer((request, response) => {
    const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
    requests.push(pathname);
    if (complete) {
      const body = COMPLETE_ARCHIVES.get(pathname.split("/").at(-1));
      if (!body) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, {
        "content-type": "application/zip",
        "content-length": body.length,
      });
      response.end(body);
      return;
    }
    response.writeHead(200, {
      "content-type": "application/zip",
      "content-length": 8 * 1024 * 1024,
    });
    response.write("PK\u0003\u0004partial");
    const timer = setInterval(() => response.write("partial"), 50);
    const stop = () => clearInterval(timer);
    request.on("close", stop);
    response.on("close", stop);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let closed = false;
  return {
    port: server.address().port,
    requests,
    setComplete(value) {
      complete = value;
    },
    async close() {
      if (closed) return;
      closed = true;
      server.closeAllConnections?.();
      await new Promise((resolvePromise) => server.close(resolvePromise));
    },
  };
}

function processGroupAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

async function snapshot(roots) {
  const entries = [];
  async function walk(root, prefix = "") {
    for (const entry of await readdir(join(root, prefix), {
      withFileTypes: true,
    })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(root, relative);
      } else if (entry.isFile()) {
        const info = await stat(join(root, relative));
        entries.push(`${relative}|${info.size}|${info.mtimeMs}`);
      }
    }
  }
  for (const root of roots) await walk(root);
  return entries.sort();
}

async function waitFor(predicate, timeout = 5_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await delay(25);
  }
  return false;
}

describePosix("browser setup recovery and idempotence", () => {
  const profiles = [];
  const mirrors = [];
  const downloads = [];

  afterAll(async () => {
    await Promise.all(downloads.map((download) => download.close()));
    await Promise.all(mirrors.map((mirror) => mirror.close()));
    await Promise.all(
      profiles.map((profile) =>
        rm(profile.root, { recursive: true, force: true }),
      ),
    );
  });

  test("installs missing libraries and repeats without changes", async () => {
    const profile = await prepareProfile();
    profiles.push(profile);
    const mirror = await startMirror(profile);
    mirrors.push(mirror);

    const first = await runSetup(profile, mirror.port);
    assert.equal(first.code, 0, first.stderr || first.stdout);
    assert.equal(
      await exists(
        join(
          profile.browser,
          "usr",
          "lib",
          "x86_64-linux-gnu",
          "libmissing.so.1",
        ),
      ),
      true,
    );
    assert.equal(await exists(join(profile.browser, "packages")), false);
    assert.equal(await exists(join(profile.browser, "indexes")), false);

    const before = await snapshot([
      join(profile.browser, "browsers"),
      join(profile.browser, "usr", "lib", "x86_64-linux-gnu"),
      join(profile.home, ".local", "share", "fonts"),
    ]);
    const second = await runSetup(profile, mirror.port);
    assert.equal(second.code, 0, second.stderr || second.stdout);
    assert.deepEqual(
      await snapshot([
        join(profile.browser, "browsers"),
        join(profile.browser, "usr", "lib", "x86_64-linux-gnu"),
        join(profile.home, ".local", "share", "fonts"),
      ]),
      before,
    );
  });

  test.skipIf(process.platform !== "linux")(
    "browser-only skips libraries and fonts on Linux",
    async () => {
      const profile = await prepareProfile();
      profiles.push(profile);
      const mirror = await startMirror(profile);
      mirrors.push(mirror);

      const result = await runSetup(profile, mirror.port, {
        args: ["--json", "--browser-only"],
      });
      assert.equal(result.code, 0, result.stderr || result.stdout);
      const payload = JSON.parse(result.stdout);
      assert.equal(payload.ok, true);
      assert.deepEqual(payload.libraries, []);
      assert.equal(await exists(profile.chrome), true);
      assert.equal(
        await exists(
          join(
            profile.browser,
            "usr",
            "lib",
            "x86_64-linux-gnu",
            "libmissing.so.1",
          ),
        ),
        false,
      );
      assert.equal(
        await exists(
          join(profile.home, ".local", "share", "fonts", "DejaVuSans.ttf"),
        ),
        false,
      );
      assert.deepEqual(mirror.requests, []);
    },
  );

  test("removes an incomplete browser version before using the complete one", async () => {
    const profile = await prepareProfile();
    profiles.push(profile);
    const mirror = await startMirror(profile);
    mirrors.push(mirror);
    const incomplete = join(
      profile.browser,
      "browsers",
      "chromium-2",
      "chrome-linux64",
      "chrome",
    );
    await writeExecutable(incomplete, "#!/bin/sh\nexit 1\n");

    const result = await runSetup(profile, mirror.port);
    assert.equal(result.code, 0, result.stderr || result.stdout);
    assert.equal(
      await exists(join(profile.browser, "browsers", "chromium-2")),
      false,
    );
    assert.equal(await exists(profile.chrome), true);
  });

  test("recovers from a cancelled download on the next run", async () => {
    const profile = await prepareProfile();
    profiles.push(profile);
    const mirror = await startMirror(profile);
    mirrors.push(mirror);
    mirror.setSlow(true);

    const setup = startSetup(profile, mirror.port);
    const partial = join(profile.browser, "indexes", "Contents-amd64.gz.part");
    const started = await waitFor(() => exists(partial));
    assert.equal(started, true, setup.output().stderr);
    setup.child.kill("SIGTERM");
    const [code, signal] = await once(setup.child, "close");
    assert.notEqual(code, 0);
    assert.equal(signal, "SIGTERM");
    assert.equal(
      await exists(join(profile.browser, "indexes", "Contents-amd64.gz")),
      false,
    );

    mirror.setSlow(false);
    const retry = await runSetup(profile, mirror.port);
    assert.equal(retry.code, 0, retry.stderr || retry.stdout);
    assert.equal(await exists(join(profile.browser, "indexes")), false);
    assert.equal(await exists(join(profile.browser, "packages")), false);
  });

  test("aborts during the Playwright Chromium download without orphan processes or partial installs", async () => {
    const profile = await prepareProfile({ withBrowser: false });
    profiles.push(profile);
    const mirror = await startMirror(profile);
    mirrors.push(mirror);
    const download = await startDownloadServer();
    downloads.push(download);

    const partialBrowser = join(
      profile.browser,
      "browsers",
      "chromium-2",
      "chrome-linux64",
      "chrome",
    );
    await writeExecutable(partialBrowser, "#!/bin/sh\nexit 1\n");

    await abortDuringChromiumDownload({
      profile,
      port: mirror.port,
      download,
    });
    assert.deepEqual(
      await chromiumVersionNames(profile),
      [],
      "a partial browser version directory remained after the abort",
    );
    assert.equal(
      await exists(join(profile.browser, "browsers", "chromium-2")),
      false,
    );
    await download.close();
  });

  test("installs cleanly after a Playwright download abort without adopting the old partial browser", async () => {
    const profile = await prepareProfile({ withBrowser: false });
    profiles.push(profile);
    const mirror = await startMirror(profile);
    mirrors.push(mirror);
    const download = await startDownloadServer();
    downloads.push(download);
    const staleDirectory = join(profile.browser, "browsers", "chromium-2");
    const staleChrome = join(staleDirectory, "chrome-linux64", "chrome");

    // Seed a markerless leftover while Playwright is still downloading. The
    // aborted run will not clean it up, so the retry has to.
    await abortDuringChromiumDownload({
      profile,
      port: mirror.port,
      download,
      whileDownloading: () =>
        writeExecutable(staleChrome, "#!/bin/sh\nprintf 'stale 1.0.0\\n'\n"),
    });
    assert.deepEqual(await chromiumVersionNames(profile), ["chromium-2"]);
    assert.equal(await exists(staleChrome), true);
    assert.equal(
      await exists(join(staleDirectory, "INSTALLATION_COMPLETE")),
      false,
    );

    download.setComplete(true);
    const retry = await runSetup(profile, mirror.port, {
      args: ["--json", "--browser-only"],
      env: downloadEnvironment(download),
    });
    assert.equal(retry.code, 0, retry.stderr || retry.stdout);
    const payload = parseSetupJson(retry.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.version, "Chromium 2.0.0");

    const installed = await chromiumVersionNames(profile);
    assert.equal(installed.length, 1, installed.join(", "));
    assert.notEqual(installed[0], "chromium-2");
    const versionDirectory = join(profile.browser, "browsers", installed[0]);
    assert.equal(
      payload.browser,
      join(versionDirectory, "chrome-linux64", "chrome"),
    );
    assert.equal(
      await exists(join(versionDirectory, "INSTALLATION_COMPLETE")),
      true,
    );
    assert.equal(await exists(staleDirectory), false);
  });
});

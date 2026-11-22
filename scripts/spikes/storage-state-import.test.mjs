import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import test from "node:test";

import { readZipEntries } from "../../ui/blueprint/fidelity.mjs";
import {
  buildCaptureEnvironment,
  resolveBrowserExecutable,
  runStorageStateSpike,
  StorageStateSpikeError,
} from "./storage-state-import.mjs";

const TARGET_URL = "http://127.0.0.1:43210/";
const TARGET_ORIGIN = "http://127.0.0.1:43210";

const temporaryDirectory = async () => {
  const cache = join(process.cwd(), ".cache");
  await mkdir(cache, { recursive: true });
  return mkdtemp(join(cache, "storage-state-spike-"));
};

const writeState = async (path, state, mode = 0o600) => {
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, { mode });
  await chmod(path, mode);
};

const cookie = (overrides = {}) => ({
  name: "session_id",
  value: "rea-spike-cookie-secret-7f3c1a9d",
  domain: "127.0.0.1",
  path: "/",
  expires: -1,
  httpOnly: false,
  secure: false,
  sameSite: "Lax",
  ...overrides,
});

const rejectsWithCode = (promise, code) =>
  assert.rejects(promise, (error) => {
    assert.ok(error instanceof StorageStateSpikeError);
    assert.equal(error.code, code);
    return true;
  });

const invalidOptions = (stateFile, outputDirectory) => ({
  stateFile,
  targetUrl: TARGET_URL,
  outputDirectory,
  browserExecutable: "/nonexistent/browser",
});

test("builds a fresh capture environment instead of forwarding the ambient one", () => {
  const environment = buildCaptureEnvironment({
    baseEnvironment: {
      PATH: "/usr/bin",
      HOME: "/tmp",
      LEAKY_AMBIENT: "must-not-be-forwarded",
      REA_BROWSER_NO_SANDBOX: "false",
    },
    secrets: {
      REA_SPIKE_SESSION_SECRET_1: "rea-spike-env-secret-7f3c1a9d",
    },
  });
  assert.equal(environment.PATH, "/usr/bin");
  assert.equal(environment.HOME, "/tmp");
  assert.equal(environment.LEAKY_AMBIENT, undefined);
  assert.equal(environment.REA_BROWSER_NO_SANDBOX, undefined);
  assert.equal(
    environment.REA_SPIKE_SESSION_SECRET_1,
    "rea-spike-env-secret-7f3c1a9d",
  );

  const sandboxOptOut = buildCaptureEnvironment({
    baseEnvironment: { PATH: "/usr/bin" },
    chromiumNoSandbox: true,
  });
  assert.equal(sandboxOptOut.REA_BROWSER_NO_SANDBOX, "true");

  assert.throws(
    () =>
      buildCaptureEnvironment({
        baseEnvironment: {},
        secrets: { REA_SPIKE_SESSION_SECRET_1: "contains-a-nul\0value" },
      }),
    (error) =>
      error instanceof StorageStateSpikeError &&
      error.code === "secret_environment",
  );
});

test("rejects state files without exact owner-only admission", async () => {
  const directory = await temporaryDirectory();
  try {
    const wrongMode = join(directory, "wrong-mode.json");
    await writeState(wrongMode, { cookies: [], origins: [] }, 0o644);
    await rejectsWithCode(
      runStorageStateSpike(invalidOptions(wrongMode, join(directory, "out"))),
      "state_file_mode",
    );

    const target = join(directory, "target.json");
    await writeState(target, { cookies: [], origins: [] });
    const link = join(directory, "link.json");
    await symlink(target, link);
    await rejectsWithCode(
      runStorageStateSpike(invalidOptions(link, join(directory, "out"))),
      "state_file_type",
    );

    await rejectsWithCode(
      runStorageStateSpike({
        ...invalidOptions("relative-state.json", join(directory, "out")),
      }),
      "state_file_path",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects unknown stores and unsupported cookie fields", async () => {
  const directory = await temporaryDirectory();
  try {
    const unknownStore = join(directory, "unknown-store.json");
    await writeState(unknownStore, {
      cookies: [],
      origins: [],
      indexedDB: [{ origin: TARGET_ORIGIN }],
    });
    await rejectsWithCode(
      runStorageStateSpike(
        invalidOptions(unknownStore, join(directory, "out")),
      ),
      "state_file_store",
    );

    const partitionKey = join(directory, "partition-key.json");
    await writeState(partitionKey, {
      cookies: [cookie({ partitionKey: { topLevelSite: TARGET_ORIGIN } })],
      origins: [],
    });
    await rejectsWithCode(
      runStorageStateSpike(
        invalidOptions(partitionKey, join(directory, "out")),
      ),
      "state_file_store",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("fails when exact-origin filtering leaves no target state", async () => {
  const directory = await temporaryDirectory();
  try {
    const state = join(directory, "unrelated-only.json");
    await writeState(state, {
      cookies: [
        cookie({
          name: "other_session",
          value: "rea-spike-unrelated-only-cookie",
          domain: "example.test",
        }),
      ],
      origins: [
        {
          origin: "http://localhost:43210",
          localStorage: [
            { name: "access_token", value: "rea-spike-unrelated-only-local" },
          ],
        },
      ],
    });
    await rejectsWithCode(
      runStorageStateSpike(invalidOptions(state, join(directory, "out"))),
      "no_target_state",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test(
  "imports a synthetic state file without persisting any of its values",
  { timeout: 90_000 },
  async () => {
    const directory = await temporaryDirectory();
    const page =
      '<!doctype html><html><body><h1 id="ready">ready</h1><pre id="state"></pre>' +
      '<script>document.getElementById("state").textContent = ' +
      '"cookie=" + document.cookie + "\\nlocal=" + localStorage.getItem("access_token");' +
      "</script></body></html>";
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(page);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    const origin = `http://127.0.0.1:${port}`;
    const targetUrl = `${origin}/`;

    const cookieSecret = "rea-spike-cookie-secret-9b2e5c7a";
    const localSecret = "rea-spike-local-secret-4f8a1d2e";
    const unrelatedCookie = "rea-spike-unrelated-cookie-1c6d";
    const expiredCookie = "rea-spike-expired-cookie-7a3f";
    const domainCookie = "rea-spike-domain-cookie-5e9b";
    const secureCookie = "rea-spike-secure-cookie-2b8c";
    const unrelatedLocal = "rea-spike-unrelated-local-8d4a";
    const allValues = [
      cookieSecret,
      localSecret,
      unrelatedCookie,
      expiredCookie,
      domainCookie,
      secureCookie,
      unrelatedLocal,
    ];

    let result;
    try {
      const stateFile = join(directory, "storage-state.json");
      await writeState(stateFile, {
        cookies: [
          cookie({ value: cookieSecret }),
          cookie({
            name: "unrelated_session",
            value: unrelatedCookie,
            domain: "example.test",
          }),
          cookie({
            name: "expired_session",
            value: expiredCookie,
            expires: 1,
          }),
          cookie({
            name: "domain_session",
            value: domainCookie,
            domain: ".127.0.0.1",
          }),
          cookie({
            name: "secure_session",
            value: secureCookie,
            secure: true,
          }),
        ],
        origins: [
          {
            origin,
            localStorage: [{ name: "access_token", value: localSecret }],
          },
          {
            origin: `http://localhost:${port}`,
            localStorage: [{ name: "access_token", value: unrelatedLocal }],
          },
        ],
      });

      const browserExecutable = resolveBrowserExecutable();
      result = await runStorageStateSpike({
        stateFile,
        targetUrl,
        outputDirectory: join(directory, "out"),
        browserExecutable,
        noSandbox: true,
        baseEnvironment: process.env,
      });

      assert.equal(result.capture.exit_code, 0);
      assert.equal(result.capture.signal, null);
      assert.equal(result.scan.clean, true);
      assert.equal(result.scan.leak_count, 0);
      assert.equal(result.scan.zip_entry_count, 5);
      assert.deepEqual(result.admission.admitted, {
        cookies: 1,
        origins: 1,
        local_storage_entries: 1,
        secrets: 2,
      });
      assert.deepEqual(result.admission.dropped, {
        unrelated_cookies: 1,
        domain_cookies: 1,
        secure_cookies_unusable: 1,
        expired_cookies: 1,
        unrelated_origins: 1,
        unrelated_local_storage_entries: 1,
      });
      assert.deepEqual(result.admission.flags, {
        http_only_cookies: 0,
        secure_cookies: 0,
        session_cookies: 1,
        persistent_cookies: 0,
      });

      const scenarioText = await readFile(result.artifacts.scenario, "utf8");
      const scenario = JSON.parse(scenarioText);
      assert.equal(scenario.browser.executable_path, browserExecutable);
      assert.equal(scenario.start_url.url, targetUrl);
      assert.deepEqual(scenario.storage.cookies, [
        {
          name: "session_id",
          value: { source: "secret", secret_id: "session-secret-1" },
          destination: { url: `${origin}/` },
          http_only: false,
          secure: false,
          same_site: "Lax",
        },
      ]);
      assert.deepEqual(scenario.storage.local_storage, [
        {
          origin,
          entries: [
            {
              name: "access_token",
              value: { source: "secret", secret_id: "session-secret-2" },
            },
          ],
        },
      ]);
      assert.deepEqual(
        scenario.secrets.map(
          ({ environment_variable }) => environment_variable,
        ),
        ["REA_SPIKE_SESSION_SECRET_1", "REA_SPIKE_SESSION_SECRET_2"],
      );

      const evidence = JSON.parse(
        await readFile(result.artifacts.evidence, "utf8"),
      );
      const finalStep = evidence.normalized_result.steps.at(-1);
      assert.equal(finalStep.step_id, "ready");
      assert.equal(finalStep.status, "completed");
      const dom = finalStep.artifacts.dom.value.text;
      assert.ok(dom.includes("session_id=[REDACTED:session-secret-1]"));
      assert.ok(dom.includes("local=[REDACTED:session-secret-2]"));
      const storage = finalStep.artifacts.storage.value;
      assert.deepEqual(
        storage.cookies.map(({ value_state, value_sha256 }) => ({
          value_state,
          value_sha256,
        })),
        [{ value_state: "redacted-secret", value_sha256: null }],
      );
      assert.deepEqual(
        storage.local_storage.map(({ value_state, value_sha256 }) => ({
          value_state,
          value_sha256,
        })),
        [{ value_state: "redacted-secret", value_sha256: null }],
      );
      assert.equal(
        evidence.parameters.storage.cookies[0].value.source,
        "secret",
      );
      assert.deepEqual(evidence.normalized_result.scenario.secret_references, [
        "session-secret-1",
        "session-secret-2",
      ]);

      const stdout = await readFile(result.artifacts.stdout_log, "utf8");
      assert.ok(
        stdout === (await readFile(result.artifacts.evidence, "utf8")),
        "capture.stdout.log differs from capture.json",
      );

      const zipBuffer = await readFile(result.artifacts.zip);
      const entries = readZipEntries(zipBuffer);
      assert.deepEqual(entries.map(({ name }) => name).sort(), [
        "admission.json",
        "capture.json",
        "capture.stderr.log",
        "capture.stdout.log",
        "scenario.json",
      ]);

      const artifactPaths = [
        result.artifacts.scenario,
        result.artifacts.admission,
        result.artifacts.evidence,
        result.artifacts.stdout_log,
        result.artifacts.stderr_log,
        result.artifacts.scan,
        result.artifacts.zip,
      ];
      for (const path of artifactPaths) {
        const bytes = await readFile(path);
        for (const value of allValues)
          assert.ok(
            !bytes.includes(Buffer.from(value)),
            `${basename(path)} contains an imported value`,
          );
      }
      for (const entry of entries) {
        for (const value of allValues)
          assert.ok(
            !entry.bytes.includes(Buffer.from(value)),
            `${entry.name} contains an imported value`,
          );
      }
      for (const value of allValues)
        assert.ok(
          !zipBuffer.includes(Buffer.from(value)),
          "the compressed ZIP contains an imported value",
        );

      assert.equal(process.env.REA_SPIKE_SESSION_SECRET_1, undefined);
      assert.equal(process.env.REA_SPIKE_SESSION_SECRET_2, undefined);
      for (const value of allValues)
        assert.ok(
          !Object.values(process.env).includes(value),
          "the parent process environment contains an imported value",
        );
    } finally {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await rm(directory, { recursive: true, force: true });
    }
  },
);

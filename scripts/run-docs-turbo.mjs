#!/usr/bin/env node

import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { withPreservedFile } from "./lib/preserved-file.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const archive = join(root, "dist", "blueprint-1.0.0-corpus.zip");
const turbo = join(root, "scripts", "run-turbo.mjs");

const status = await withPreservedFile(
  archive,
  () =>
    new Promise((resolveStatus, reject) => {
      const child = spawn(
        process.execPath,
        [turbo, "run", "docs:check:built", ...process.argv.slice(2)],
        { cwd: root, env: process.env, stdio: "inherit" },
      );
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (signal !== null) {
          process.stderr.write(
            `Docs check Turbo run terminated by ${signal}; archived package restored.\n`,
          );
          resolveStatus(1);
          return;
        }
        resolveStatus(code ?? 1);
      });
    }),
);

if (status !== 0) process.exitCode = status;

import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const readOptional = async (path) => {
  try {
    return await readFile(path);
  } catch (cause) {
    if (cause?.code === "ENOENT") return undefined;
    throw cause;
  }
};

const readOriginal = async (path) => {
  try {
    return await readFile(path);
  } catch (cause) {
    if (cause?.code === "ENOENT")
      throw new Error(`Cannot preserve ${path}: the file is missing`);
    throw cause;
  }
};

/**
 * Run `operation` while preserving the exact bytes and permissions of `path`.
 * A missing, deleted, or changed file is restored after success or failure.
 */
export const withPreservedFile = async (path, operation) => {
  const original = await readOriginal(path);
  const originalPermissions = (await stat(path)).mode & 0o7777;
  let result;
  let operationError;
  try {
    result = await operation();
  } catch (error) {
    operationError = error;
  }

  let restoreError;
  try {
    const current = await readOptional(path);
    if (current === undefined || !current.equals(original)) {
      await mkdir(dirname(path), { recursive: true });
      const temporary = join(
        dirname(path),
        `.${basename(path)}.${randomUUID()}.restore`,
      );
      try {
        await writeFile(temporary, original, { mode: originalPermissions });
        await chmod(temporary, originalPermissions);
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
    } else if (((await stat(path)).mode & 0o7777) !== originalPermissions) {
      await chmod(path, originalPermissions);
    }
  } catch (error) {
    restoreError = error;
  }

  if (operationError !== undefined && restoreError !== undefined)
    throw new AggregateError(
      [operationError, restoreError],
      `Cannot restore ${path} after its operation failed`,
    );
  if (operationError !== undefined) throw operationError;
  if (restoreError !== undefined) throw restoreError;
  return result;
};

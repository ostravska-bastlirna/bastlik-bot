import { DatabaseSync } from "node:sqlite";
import { existsSync, realpathSync } from "node:fs";
import { resolve, dirname, basename, join } from "node:path";
import { AppError } from "../observability/errors.js";
export const acquireInstanceLock = (databasePath: string): (() => void) => {
  const absolute = resolve(databasePath);
  const canonical = existsSync(absolute)
    ? realpathSync(absolute)
    : join(realpathSync(dirname(absolute)), basename(absolute));
  let lock: DatabaseSync | undefined;
  try {
    lock = new DatabaseSync(`${canonical}.lock.sqlite`);
    lock.exec(
      "PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; CREATE TABLE IF NOT EXISTS instance_lock(id INTEGER PRIMARY KEY); BEGIN EXCLUSIVE;",
    );
  } catch (error) {
    lock?.close();
    const busy =
      error instanceof Error &&
      "errcode" in error &&
      (error.errcode === 5 || error.errcode === 6);
    throw new AppError(
      busy ? "INSTANCE_ALREADY_RUNNING" : "INSTANCE_LOCK_FAILED",
      { cause: error },
    );
  }
  let released = false;
  return () => {
    if (!released) {
      lock!.close();
      released = true;
    }
  };
};

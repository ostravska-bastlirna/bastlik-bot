import { stat } from "node:fs/promises";
import { resolve } from "node:path";
try {
  const info = await stat(
    resolve(process.env.DATA_DIR ?? "./data", "heartbeat"),
  );
  if (Date.now() - info.mtimeMs > 60000) throw new Error("stale");
  console.info("Discord gateway heartbeat is recent.");
} catch {
  console.error("Discord heartbeat missing or stale.");
  process.exitCode = 1;
}

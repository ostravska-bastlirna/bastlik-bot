import { AppError } from "./observability/errors.js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadEnvFile } from "node:process";
import type { Client } from "discord.js";
import { loadConfig } from "./config/env.js";
import { createPiGenerator } from "./agent/pi.js";
import { DraftStore } from "./drafts/store.js";
import { PollService } from "./workflows/service.js";
import { startBot } from "./discord/bot.js";
import {
  createLogger,
  operationId,
  withOperation,
  type StartupStep,
} from "./observability/logger.js";
import { flushSentry, initSentry } from "./observability/sentry.js";
import { OperationLifecycle } from "./runtime/lifecycle.js";
import { createShutdown } from "./runtime/shutdown.js";
process.umask(0o077);
const logger = createLogger();
const lifecycle = new OperationLifecycle();
let store: DraftStore | undefined;
let client: Client | undefined;
let heartbeat: ReturnType<typeof setInterval> | undefined;
let shutdownTimeoutMs = 20000;
let startupStep: StartupStep = "config";
const enterStep = (step: StartupStep): void => {
  startupStep = step;
  logger.write({ level: "info", event: "startup.step", meta: { step } });
};
const shutdown = createShutdown({
  flushTelemetry: () => flushSentry(),
  lifecycle,
  logger,
  timeoutMs: () => shutdownTimeoutMs,
  stopHeartbeat: () => clearInterval(heartbeat),
  stopTransport: async () => {
    await client?.destroy();
  },
  closeStore: () => store?.close(),
});
process.on("SIGTERM", () => {
  void shutdown();
});
process.on("SIGINT", () => {
  void shutdown();
});
const startupId = operationId();
void lifecycle
  .run(() =>
    withOperation(startupId, async () => {
      logger.write({ level: "info", event: "application.starting" });
      try {
        loadEnvFile();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      // After the env file is loaded, so configuration failures are reported as well.
      await initSentry();
      enterStep("config");
      const config = loadConfig();
      shutdownTimeoutMs = config.shutdownTimeoutMs;
      enterStep("storage");
      await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
      if (lifecycle.isStopping) throw new AppError("SHUTTING_DOWN");
      // Acquire exclusive process ownership before Pi startup and before send recovery.
      store = new DraftStore(resolve(config.dataDir, "bastlirna.sqlite"));
      enterStep("model");
      const generate = await createPiGenerator(config, {
        signal: lifecycle.generationSignal,
        logger,
      });
      const service = new PollService(store, generate, {
        timeoutMs: config.pollTimeoutMs,
        retries: config.pollRetries,
        signal: lifecycle.generationSignal,
      });
      if (lifecycle.isStopping) throw new AppError("SHUTTING_DOWN");
      client = await startBot({
        config,
        service,
        lifecycle,
        logger,
        onStep: enterStep,
      });
      if (!lifecycle.isStopping) {
        enterStep("heartbeat");
        let heartbeatFailing = false;
        heartbeat = setInterval(() => {
          if (client?.isReady())
            void writeFile(
              resolve(config.dataDir, "heartbeat"),
              new Date().toISOString(),
            ).then(
              () => {
                heartbeatFailing = false;
              },
              (error) => {
                // Report the first failure of a streak, not every 15 seconds.
                if (heartbeatFailing) return;
                heartbeatFailing = true;
                logger.write({
                  level: "error",
                  event: "health.failed",
                  operationId: operationId(),
                  error,
                  meta: { phase: "health" },
                });
              },
            );
        }, 15000);
        logger.write({ level: "info", event: "application.ready" });
      }
    }),
  )
  .catch(async (error) => {
    if (!lifecycle.isStopping) {
      logger.write({
        level: "error",
        event: "application.failed",
        operationId: startupId,
        error,
        meta: { phase: "startup", step: startupStep },
      });
      process.exitCode = 1;
    }
    await shutdown();
  });

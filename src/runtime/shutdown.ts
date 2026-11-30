import {
  operationId,
  withOperation,
  type Logger,
} from "../observability/logger.js";
import type { OperationLifecycle } from "./lifecycle.js";
type ShutdownOptions = {
  lifecycle: OperationLifecycle;
  logger: Logger;
  timeoutMs: number | (() => number);
  stopHeartbeat?: () => void;
  stopTransport: () => void | Promise<void>;
  closeStore: () => void;
  forceExit?: (code: number) => void;
  /** Bounded flush of queued error reports (2 s in production), run last. */
  flushTelemetry?: () => Promise<void>;
};
export const createShutdown = ({
  lifecycle,
  logger,
  timeoutMs,
  stopHeartbeat,
  stopTransport,
  closeStore,
  forceExit: exitProcess = (code) => process.exit(code),
  flushTelemetry,
}: ShutdownOptions): (() => Promise<void>) => {
  let stopping: Promise<void> | undefined;
  const flush = async (): Promise<void> => {
    try {
      await flushTelemetry?.();
    } catch {
      /* Telemetry cannot block or fail shutdown. */
    }
  };
  const forceExit = async (code: number): Promise<void> => {
    await flush();
    exitProcess(code);
  };
  return () => {
    if (stopping) return stopping;
    const id = operationId();
    lifecycle.stopAccepting();
    stopHeartbeat?.();
    const budget = typeof timeoutMs === "function" ? timeoutMs() : timeoutMs;
    const deadline = performance.now() + budget;
    stopping = withOperation(id, async () => {
      logger.write({
        level: "info",
        event: "shutdown.started",
        meta: { pendingOperations: lifecycle.pendingOperations },
      });
      try {
        if (
          !(await lifecycle.drain(Math.max(0, deadline - performance.now())))
        ) {
          logger.write({
            level: "error",
            event: "shutdown.deadline",
            meta: { pendingOperations: lifecycle.pendingOperations },
          });
          // Do not release the store lock while old operations might still be alive.
          // Process termination releases the OS lock; startup recovers uncertain sends.
          await forceExit(1);
          return;
        }
        let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
        let transportClosed: boolean;
        try {
          transportClosed = await Promise.race([
            Promise.resolve()
              .then(stopTransport)
              .then(() => true),
            new Promise<boolean>((r) => {
              cleanupTimer = setTimeout(
                () => r(false),
                Math.max(0, deadline - performance.now()),
              );
            }),
          ]);
        } finally {
          clearTimeout(cleanupTimer);
        }
        if (!transportClosed) {
          logger.write({
            level: "error",
            event: "shutdown.deadline",
            meta: { pendingOperations: lifecycle.pendingOperations },
          });
          await forceExit(1);
          return;
        }
        closeStore();
        logger.write({ level: "info", event: "shutdown.completed" });
        await flush();
      } catch (error) {
        logger.write({ level: "error", event: "shutdown.failed", error });
        await forceExit(1);
      }
    });
    return stopping;
  };
};

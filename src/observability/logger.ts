import { AsyncLocalStorage } from "node:async_hooks";
import { writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { diagnosticCode, discordDiagnosticCode } from "./errors.js";
import { reportToSentry } from "./sentry.js";
export type LogEvent =
  | "application.starting"
  | "application.ready"
  | "application.failed"
  | "startup.step"
  | "commands.registered"
  | "operation.started"
  | "operation.completed"
  | "operation.failed"
  | "response.failed"
  | "model.request"
  | "model.failed"
  | "publication.started"
  | "publication.completed"
  | "publication.failed"
  | "dependency.failed"
  | "gateway.ready"
  | "gateway.failed"
  | "gateway.disconnected"
  | "gateway.reconnecting"
  | "gateway.resumed"
  | "health.failed"
  | "shutdown.started"
  | "shutdown.completed"
  | "shutdown.deadline"
  | "shutdown.failed";
export type LogMeta = {
  durationMs?: number;
  inputBytes?: number;
  contextLength?: number;
  outputTokens?: number;
  pendingOperations?: number;
  revision?: number;
  draftId?: string;
  messageId?: string;
  step?: StartupStep;
  closeCode?: number;
  phase?:
    | "startup"
    | "generation"
    | "publication"
    | "interaction"
    | "message"
    | "shutdown"
    | "api"
    | "response"
    | "health";
};
export type StartupStep =
  "config" | "storage" | "model" | "commands" | "gateway" | "heartbeat";
type LogEntry = {
  level: "info" | "warn" | "error";
  event: LogEvent;
  operationId?: string;
  error?: unknown;
  meta?: LogMeta;
};
/** Serialized log line: explicit safe fields only, shared by stderr and Sentry. */
export type LogRecord = {
  timestamp: string;
  level: LogEntry["level"];
  event: LogEvent;
  operationId?: string;
  code?: string;
  causeCode?: string;
  discordCode?: number | string;
  fields?: string[];
  status?: number;
  meta?: Record<string, string | number>;
};
export type Logger = { write: (entry: LogEntry) => void };
type Reporter = (record: LogRecord, error: unknown) => void;
const steps = new Set<string>([
  "config",
  "storage",
  "model",
  "commands",
  "gateway",
  "heartbeat",
]);
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const phases = new Set([
  "startup",
  "generation",
  "publication",
  "interaction",
  "message",
  "shutdown",
  "api",
  "response",
  "health",
]);
const context = new AsyncLocalStorage<string>();
export const withOperation = <T>(id: string, action: () => T): T =>
  context.run(id, action);
export const operationId = (): string => randomUUID();
export const createLogger = (
  sink: (line: string) => void = (line) => {
    writeSync(process.stderr.fd, line + "\n");
  },
  report: Reporter = reportToSentry,
): Logger => ({
  write: (entry) => {
    const meta: Record<string, string | number> = {};
    for (const key of [
      "durationMs",
      "inputBytes",
      "contextLength",
      "outputTokens",
      "pendingOperations",
      "revision",
    ] as const) {
      const value = entry.meta?.[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0)
        meta[key] = value;
    }
    if (entry.meta?.draftId && uuid.test(entry.meta.draftId))
      meta.draftId = entry.meta.draftId;
    if (entry.meta?.messageId && /^\d{17,20}$/.test(entry.meta.messageId))
      meta.messageId = entry.meta.messageId;
    if (entry.meta?.phase && phases.has(entry.meta.phase))
      meta.phase = entry.meta.phase;
    if (entry.meta?.step && steps.has(entry.meta.step))
      meta.step = entry.meta.step;
    const closeCode = entry.meta?.closeCode;
    if (
      typeof closeCode === "number" &&
      Number.isInteger(closeCode) &&
      closeCode >= 1000 &&
      closeCode <= 4999
    )
      meta.closeCode = closeCode;
    const discordCode = entry.error
      ? discordDiagnosticCode(entry.error)
      : undefined;
    const status =
      entry.error && typeof entry.error === "object" && "status" in entry.error
        ? entry.error.status
        : undefined;
    // Explicit fields only: never serialize Error.message/stack/cause, arbitrary metadata or payloads.
    const fields =
      entry.error instanceof Error &&
      "issues" in entry.error &&
      Array.isArray(entry.error.issues)
        ? [
            ...new Set(
              entry.error.issues.flatMap((issue: unknown) => {
                if (
                  !issue ||
                  typeof issue !== "object" ||
                  !("path" in issue) ||
                  !Array.isArray(issue.path)
                )
                  return [];
                const field = issue.path[0];
                return typeof field === "string" &&
                  /^(DISCORD_TOKEN|DISCORD_APPLICATION_ID|DISCORD_GUILD_ID|OWNER_ID|BOT_CHANNEL_ID|PUBLISH_CHANNEL_IDS|DATA_DIR|MODEL_PROVIDER|MODEL_BASE_URL|MODEL_ID|MODEL_API_KEY|MODEL_CONTEXT_LENGTH|MODEL_OUTPUT_TOKENS|MODEL_TEMPERATURE|MODEL_TIMEOUT_MS|SHUTDOWN_TIMEOUT_MS|ALLOW_REMOTE_MODEL|ANONYLIST_TIMEOUT_MS|ANONYLIST_RETRIES)$/.test(
                    field,
                  )
                  ? [field]
                  : [];
              }),
            ),
          ]
        : [];
    const causeCode =
      entry.error instanceof Error
        ? diagnosticCode(entry.error.cause)
        : "UNEXPECTED_ERROR";
    const id = entry.operationId ?? context.getStore();
    const record: LogRecord = {
      timestamp: new Date().toISOString(),
      level: entry.level,
      event: entry.event,
      ...(id && uuid.test(id) ? { operationId: id } : {}),
      ...(entry.error ? { code: diagnosticCode(entry.error) } : {}),
      ...(causeCode !== "UNEXPECTED_ERROR" ? { causeCode } : {}),
      ...(discordCode !== undefined ? { discordCode } : {}),
      ...(fields.length ? { fields } : {}),
      ...(typeof status === "number" &&
      Number.isInteger(status) &&
      status >= 100 &&
      status <= 599
        ? { status }
        : {}),
      ...(Object.keys(meta).length ? { meta } : {}),
    };
    try {
      sink(JSON.stringify(record));
    } catch {
      /* Logging cannot change publication outcome. */
    }
    try {
      report(record, entry.error);
    } catch {
      /* Error reporting cannot change application behavior. */
    }
  },
});
export const silentLogger: Logger = { write: () => {} };

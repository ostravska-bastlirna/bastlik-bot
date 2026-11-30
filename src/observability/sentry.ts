import type * as SentryModule from "@sentry/node";
import type { ErrorEvent } from "@sentry/node";
import type { LogRecord } from "./logger.js";

// Loaded only when SENTRY_DSN is set, so startup without reporting pays no import cost.
let Sentry: typeof SentryModule | undefined;

const REDACTED = "[redacted]";
// Integrations that could record request URLs (interaction tokens), console output or variables.
const unsafeIntegrations = new Set([
  "Console",
  "Http",
  "NodeFetch",
  "LocalVariables",
]);

/**
 * Keeps credentials, prompts, poll data, voter information and host identity out of Sentry.
 * Only events produced by the structured logger keep their (already safe) message text.
 */
export const sanitizeSentryEvent = (event: ErrorEvent): ErrorEvent => {
  delete event.user;
  delete event.extra;
  delete event.breadcrumbs;
  delete event.request;
  delete event.server_name;
  const fromLogger = event.tags?.source === "logger";
  if (!fromLogger && event.message) event.message = REDACTED;
  for (const value of event.exception?.values ?? []) {
    // Uncaught errors bypass the logger; their text may contain tokens or payloads.
    if (!fromLogger && value.value) value.value = REDACTED;
    for (const frame of value.stacktrace?.frames ?? []) delete frame.vars;
  }
  return event;
};

/** Initializes error reporting when SENTRY_DSN is set. Tracing and PII stay disabled. */
export const initSentry = async (
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> => {
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) return false;
  Sentry ??= await import("@sentry/node");
  Sentry.init({
    dsn,
    environment:
      env.SENTRY_ENVIRONMENT?.trim() || env.NODE_ENV || "development",
    release: env.SENTRY_RELEASE?.trim() || undefined,
    sendDefaultPii: false,
    // tracesSampleRate stays unset: errors only, no spans.
    skipOpenTelemetrySetup: true,
    includeLocalVariables: false,
    attachStacktrace: true,
    integrations: (defaults) =>
      defaults.filter(
        (integration) => !unsafeIntegrations.has(integration.name),
      ),
    beforeBreadcrumb: () => null,
    beforeSend: sanitizeSentryEvent,
  });
  return true;
};

/** Flushes queued events; used during shutdown so startup failures still arrive. */
export const flushSentry = async (timeoutMs = 2000): Promise<void> => {
  if (!Sentry?.isInitialized()) return;
  await Sentry.close(timeoutMs);
};

// Error with a safe title and only the original stack frames (code locations), never its message.
const safeError = (title: string, name: string, source: unknown): Error => {
  const error = new Error(title);
  error.name = name;
  const frames =
    source instanceof Error && typeof source.stack === "string"
      ? source.stack.split("\n").filter((line) => /^\s+at\s/.test(line))
      : [];
  if (frames.length) error.stack = `${name}: ${title}\n${frames.join("\n")}`;
  return error;
};

/** Central reporter for warn/error log records. Info records stay in the local log only. */
export const reportToSentry = (record: LogRecord, error: unknown): void => {
  const sentry = Sentry;
  if (record.level === "info" || !sentry?.isInitialized()) return;
  sentry.withScope((scope) => {
    scope.setLevel(record.level === "warn" ? "warning" : "error");
    scope.setTag("source", "logger");
    scope.setTag("event", record.event);
    if (record.code) scope.setTag("code", record.code);
    if (record.causeCode) scope.setTag("cause_code", record.causeCode);
    if (record.discordCode !== undefined)
      scope.setTag("discord_code", String(record.discordCode));
    if (record.status !== undefined)
      scope.setTag("status", String(record.status));
    for (const key of ["phase", "step", "closeCode"] as const) {
      const value = record.meta?.[key];
      if (value !== undefined) scope.setTag(key, String(value));
    }
    if (record.operationId) scope.setTag("operation_id", record.operationId);
    scope.setContext("diagnostic", { ...record });
    scope.setFingerprint([
      record.event,
      record.code ?? "none",
      String(record.discordCode ?? record.status ?? ""),
    ]);
    const title = [record.event, record.code, record.discordCode]
      .filter((part) => part !== undefined)
      .join(" ");
    if (record.level === "error")
      sentry.captureException(
        safeError(title, record.code ?? "LoggedError", error),
      );
    else sentry.captureMessage(title);
  });
};

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ErrorEvent } from "@sentry/node";
import { DraftStore } from "../src/drafts/store.js";
import { publishApproved } from "../src/discord/publish.js";
import { AppError } from "../src/observability/errors.js";
import { createLogger, type LogRecord } from "../src/observability/logger.js";
import { sanitizeSentryEvent } from "../src/observability/sentry.js";

// Shape of @discordjs/rest DiscordAPIError: name "DiscordAPIError[<code>]", numeric code, raw message.
class FakeDiscordAPIError extends Error {
  constructor(
    readonly code: number,
    readonly status: number,
  ) {
    super("Missing Access SECRET-route-token");
  }
  override get name(): string {
    return `DiscordAPIError[${this.code}]`;
  }
}
// Shape of a discord.js DiscordjsError: name "Error [<code>]", string code.
class FakeDiscordjsError extends Error {
  constructor(readonly code: string) {
    super("SECRET gateway text");
  }
  override get name(): string {
    return `Error [${this.code}]`;
  }
}

const capture = () => {
  const lines: string[] = [];
  const reports: LogRecord[] = [];
  const logger = createLogger(
    (line) => lines.push(line),
    (record) => reports.push(record),
  );
  return { lines, reports, logger };
};

test("Discord REST and gateway errors log their safe reason code, never the message", () => {
  const { lines, logger } = capture();
  logger.write({
    level: "error",
    event: "application.failed",
    error: new FakeDiscordAPIError(50001, 403),
    meta: { phase: "startup", step: "commands" },
  });
  logger.write({
    level: "error",
    event: "application.failed",
    error: new AppError("PUBLICATION_UNCERTAIN", {
      cause: new FakeDiscordjsError("DisallowedIntents"),
    }),
  });
  const first = JSON.parse(lines[0]!);
  assert.equal(first.discordCode, 50001);
  assert.equal(first.status, 403);
  assert.equal(first.meta.step, "commands");
  assert.equal(JSON.parse(lines[1]!).discordCode, "DisallowedIntents");
  assert.ok(!/SECRET|Missing Access/.test(lines.join("\n")));
});

test("unknown codes, steps and close codes are not serialized", () => {
  const { lines, logger } = capture();
  logger.write({
    level: "warn",
    event: "gateway.disconnected",
    error: Object.assign(new Error("x"), { code: "SECRET-CODE" }),
    meta: { closeCode: 4014, step: "SECRET" as never },
  });
  logger.write({
    level: "warn",
    event: "gateway.disconnected",
    meta: { closeCode: 99999 },
  });
  const first = JSON.parse(lines[0]!);
  assert.equal(first.discordCode, undefined);
  assert.equal(first.meta.closeCode, 4014);
  assert.equal(first.meta.step, undefined);
  assert.equal(JSON.parse(lines[1]!).meta, undefined);
});

test("reporter receives the same safe record and cannot break logging", () => {
  const lines: string[] = [];
  let reported: LogRecord | undefined;
  const logger = createLogger(
    (line) => lines.push(line),
    (record) => {
      reported = record;
      throw new Error("reporter down");
    },
  );
  assert.doesNotThrow(() =>
    logger.write({
      level: "error",
      event: "operation.failed",
      error: new FakeDiscordAPIError(50013, 403),
    }),
  );
  assert.deepEqual(reported, JSON.parse(lines[0]!));
});

test("failed publication records the Discord JSON error code from the response", async () => {
  const store = new DraftStore(":memory:");
  const d = store.create({
    discord: "Shrnutí\nhttps://anonylist.app/p/ce8s-5veq",
    outline: "# Vyhodnocení\n\nhttps://anonylist.app/p/ce8s-5veq",
    pollUrl: "https://anonylist.app/p/ce8s-5veq",
    pollTimestamp: "now",
    instructions: "",
    poll: {},
  });
  store.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
  const { lines, logger } = capture();
  await assert.rejects(
    publishApproved({
      store,
      id: d.id,
      revision: 1,
      destination: "4",
      token: "secret",
      logger,
      fetcher: async () =>
        new Response(
          JSON.stringify({
            code: 50013,
            message: "SECRET Missing Permissions",
          }),
          { status: 403 },
        ),
    }),
  );
  const failed = lines
    .map((line) => JSON.parse(line))
    .find((record) => record.event === "publication.failed");
  assert.equal(failed.discordCode, 50013);
  assert.equal(failed.status, 403);
  assert.ok(!lines.join("\n").includes("SECRET"));
});

test("Sentry sanitizer strips request, user, breadcrumbs and text of uncaught errors", () => {
  const uncaught = sanitizeSentryEvent({
    type: undefined,
    message: "SECRET prompt",
    server_name: "SECRET-host",
    user: { id: "SECRET-user" },
    extra: { prompt: "SECRET" },
    breadcrumbs: [{ message: "SECRET" }],
    request: { url: "https://discord.com/api/webhooks/1/SECRET" },
    exception: {
      values: [
        {
          type: "Error",
          value: "SECRET token",
          stacktrace: { frames: [{ filename: "a.js", vars: { t: "SECRET" } }] },
        },
      ],
    },
  } as ErrorEvent);
  assert.ok(!JSON.stringify(uncaught).includes("SECRET"));
  assert.equal(uncaught.exception?.values?.[0]?.type, "Error");
  const logged = sanitizeSentryEvent({
    type: undefined,
    tags: { source: "logger" },
    exception: {
      values: [{ type: "CONFIG_INVALID", value: "application.failed" }],
    },
  } as ErrorEvent);
  assert.equal(logged.exception?.values?.[0]?.value, "application.failed");
});

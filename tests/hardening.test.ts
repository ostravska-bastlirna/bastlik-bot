import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DraftStore } from "../src/drafts/store.js";
import { assertContextBudget } from "../src/agent/context-budget.js";
import { createLogger } from "../src/observability/logger.js";
import { AppError } from "../src/observability/errors.js";
import { OperationLifecycle } from "../src/runtime/lifecycle.js";

test("complete provider payload and response reserve determine context admission", () => {
  const payload = {
    messages: [
      { role: "system", content: "s".repeat(2000) },
      { role: "user", content: "x".repeat(1800) },
    ],
  };
  assert.throws(
    () =>
      assertContextBudget({ payload, contextLength: 4096, outputTokens: 512 }),
    (e) => e instanceof AppError && e.code === "CONTEXT_LIMIT",
  );
  assert.doesNotThrow(() =>
    assertContextBudget({ payload, contextLength: 8192, outputTokens: 512 }),
  );
  assert.throws(() =>
    assertContextBudget({
      payload: { messages: [{ role: "user", content: "ř".repeat(1800) }] },
      contextLength: 4096,
      outputTokens: 512,
    }),
  );
});

test("structured logs never serialize errors, causes, secrets, prompts or unknown metadata", () => {
  const lines: string[] = [];
  const logger = createLogger((line) => lines.push(line));
  const error = Object.assign(new Error("secret-token Alice poll body"), {
    stack: "secret-stack",
    cause: new Error("secret-cause"),
    code: "SECRET-CODE",
    status: 503,
  });
  logger.write({
    level: "error",
    event: "operation.failed",
    operationId: "00000000-0000-4000-8000-000000000001",
    error,
    meta: {
      durationMs: 42,
      prompt: "SECRET-PROMPT",
      token: "SECRET-TOKEN",
      draftId: "secret-draft",
    } as never,
  });
  const record = JSON.parse(lines[0]!);
  assert.equal(record.code, "UNEXPECTED_ERROR");
  assert.equal(record.status, 503);
  assert.equal(record.operationId, "00000000-0000-4000-8000-000000000001");
  assert.equal(record.meta.durationMs, 42);
  assert.ok(!/secret|Alice|prompt|cause|stack/i.test(lines[0]!));
  logger.write({
    level: "error",
    event: "operation.failed",
    error: new AppError("CONTEXT_LIMIT"),
  });
  assert.equal(JSON.parse(lines[1]!).code, "CONTEXT_LIMIT");
});

test("second store cannot change a live publication, lock is released on close", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bastlirna-exclusive-"));
  const path = join(dir, "db.sqlite");
  let store: DraftStore | undefined;
  try {
    store = new DraftStore(path);
    const d = store.create({
      discord: "Test",
      outline: "# Test",
      pollUrl: "https://anonylist.app/p/ce8s-5veq",
      pollTimestamp: "now",
      instructions: "",
      poll: {},
    });
    store.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
    store.reserve({ id: d.id, revision: 1, destination: "4" });
    assert.throws(
      () => new DraftStore(path),
      (e) => e instanceof AppError && e.code === "INSTANCE_ALREADY_RUNNING",
    );
    assert.equal(store.get(d.id).state, "sending");
    store.published({ id: d.id, messageId: "123456789012345678" });
    store.close();
    store = undefined;
    const reopened = new DraftStore(path);
    assert.equal(reopened.get(d.id).messageId, "123456789012345678");
    reopened.close();
  } finally {
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("shutdown rejects new work, cancels generation and drains publication before cleanup", async () => {
  const lifecycle = new OperationLifecycle();
  let finish: () => void = () => {};
  let completed = false;
  const send = lifecycle.run(async () => {
    await new Promise<void>((r) => (finish = r));
    completed = true;
  });
  lifecycle.stopAccepting();
  assert.ok(lifecycle.generationSignal.aborted);
  await assert.rejects(
    lifecycle.run(async () => {}),
    (e) => e instanceof AppError && e.code === "SHUTTING_DOWN",
  );
  let drained = false;
  const drain = lifecycle.drain(1000).then((result) => {
    drained = result;
  });
  await Promise.resolve();
  assert.equal(drained, false);
  assert.equal(completed, false);
  finish();
  await send;
  await drain;
  assert.equal(drained, true);
  assert.equal(completed, true);
});

test("shutdown has a finite deadline even for an uncooperative operation", async () => {
  const lifecycle = new OperationLifecycle();
  let finish: () => void = () => {};
  const operation = lifecycle.run(() => new Promise<void>((r) => (finish = r)));
  lifecycle.stopAccepting();
  assert.equal(await lifecycle.drain(10), false);
  finish();
  await operation;
  assert.equal(await lifecycle.drain(10), true);
});

test("shutdown cleanup waits for the exact in-flight publication record", async () => {
  const { createShutdown } = await import("../src/runtime/shutdown.js");
  const lifecycle = new OperationLifecycle();
  const store = new DraftStore(":memory:");
  const { publishApproved } = await import("../src/discord/publish.js");
  const d = store.create({
    discord: "Test\nhttps://anonylist.app/p/ce8s-5veq",
    outline: "# Test\nhttps://anonylist.app/p/ce8s-5veq",
    pollUrl: "https://anonylist.app/p/ce8s-5veq",
    pollTimestamp: "now",
    instructions: "",
    poll: {},
  });
  store.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
  let resolveResponse: (response: Response) => void = () => {};
  let requestStarted: () => void = () => {};
  const ready = new Promise<void>((r) => (requestStarted = r));
  let closed = false;
  let forced = false;
  const publication = lifecycle.run(() =>
    publishApproved({
      store,
      id: d.id,
      revision: 1,
      destination: "4",
      token: "unused",
      fetcher: async () => {
        requestStarted();
        return new Promise<Response>((r) => (resolveResponse = r));
      },
    }),
  );
  await ready;
  const shutdown = createShutdown({
    lifecycle,
    logger: createLogger(() => {}),
    timeoutMs: 1000,
    stopTransport: () => {},
    closeStore: () => {
      assert.equal(store.get(d.id).messageId, "123456789012345678");
      closed = true;
      store.close();
    },
    forceExit: () => {
      forced = true;
    },
  });
  const stopped = shutdown();
  assert.equal(closed, false);
  resolveResponse(Response.json({ id: "123456789012345678" }));
  await publication;
  await stopped;
  assert.equal(closed, true);
  assert.equal(forced, false);
  await shutdown();
});

test(
  "OS releases singleton lock after a crashed owner and pending send recovers",
  { timeout: 10000 },
  async () => {
    const { spawn } = await import("node:child_process");
    const dir = await mkdtemp(join(tmpdir(), "bastlirna-crash-lock-"));
    const path = join(dir, "db.sqlite");
    const script = `import {DraftStore} from ${JSON.stringify(new URL("../src/drafts/store.ts", import.meta.url).href)};const s=new DraftStore(${JSON.stringify(path)});const d=s.create({discord:'Test',outline:'# Test',pollUrl:'https://anonylist.app/p/ce8s-5veq',pollTimestamp:'now',instructions:'',poll:{}});s.approve({id:d.id,revision:1,destination:'4',actor:'1'});s.reserve({id:d.id,revision:1,destination:'4'});console.log(d.id);setInterval(()=>{},1000);`;
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const exited = once(child, "exit");
    try {
      const [data] = await Promise.race([
        once(child.stdout, "data"),
        exited.then(() => {
          throw new Error("Lock owner exited before readiness.");
        }),
      ]);
      const id = String(data).trim();
      assert.throws(
        () => new DraftStore(path),
        (e) => e instanceof AppError && e.code === "INSTANCE_ALREADY_RUNNING",
      );
      child.kill("SIGKILL");
      await exited;
      const store = new DraftStore(path);
      try {
        assert.equal(store.get(id).state, "uncertain");
      } finally {
        store.close();
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("correlation survives concurrent async work and publication never logs credentials/content", async () => {
  const { withOperation } = await import("../src/observability/logger.js");
  const { publishApproved } = await import("../src/discord/publish.js");
  const lines: string[] = [];
  const logger = createLogger((line) => lines.push(line));
  const a = "00000000-0000-4000-8000-000000000001";
  const b = "00000000-0000-4000-8000-000000000002";
  await Promise.all([
    withOperation(a, async () => {
      await new Promise((r) => setTimeout(r, 5));
      logger.write({
        level: "info",
        event: "operation.completed",
        meta: { revision: 1 },
      });
    }),
    withOperation(b, async () => {
      logger.write({
        level: "info",
        event: "operation.completed",
        meta: { revision: 2 },
      });
    }),
  ]);
  assert.equal(
    JSON.parse(lines.find((l) => JSON.parse(l).meta.revision === 1)!)
      .operationId,
    a,
  );
  assert.equal(
    JSON.parse(lines.find((l) => JSON.parse(l).meta.revision === 2)!)
      .operationId,
    b,
  );
  const store = new DraftStore(":memory:");
  try {
    const d = store.create({
      discord: "Private content\nhttps://anonylist.app/p/ce8s-5veq",
      outline: "# Private content\nhttps://anonylist.app/p/ce8s-5veq",
      pollUrl: "https://anonylist.app/p/ce8s-5veq",
      pollTimestamp: "now",
      instructions: "Private instructions",
      poll: {},
    });
    store.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
    await withOperation(a, () =>
      publishApproved({
        store,
        id: d.id,
        revision: 1,
        destination: "4",
        token: "VERY-SECRET-TOKEN",
        logger,
        fetcher: async () => Response.json({ id: "123456789012345678" }),
      }),
    );
    const published = lines
      .map((l) => JSON.parse(l))
      .find((l) => l.event === "publication.completed");
    assert.equal(published.operationId, a);
    assert.equal(published.meta.messageId, "123456789012345678");
    assert.ok(!/Private|VERY-SECRET|anonylist/.test(lines.join("\n")));
  } finally {
    store.close();
  }
});

test("forced shutdown deadline never unlocks a store while work is still alive", async () => {
  const { createShutdown } = await import("../src/runtime/shutdown.js");
  const lifecycle = new OperationLifecycle();
  let finish: () => void = () => {};
  const pending = lifecycle.run(() => new Promise<void>((r) => (finish = r)));
  let closed = false;
  let exitCode: number | undefined;
  const lines: string[] = [];
  const stop = createShutdown({
    lifecycle,
    logger: createLogger((l) => lines.push(l)),
    timeoutMs: 10,
    stopTransport: () => {},
    closeStore: () => {
      closed = true;
    },
    forceExit: (code) => {
      exitCode = code;
    },
  });
  await stop();
  assert.equal(exitCode, 1);
  assert.equal(closed, false);
  assert.ok(lines.some((l) => JSON.parse(l).event === "shutdown.deadline"));
  finish();
  await pending;
});

test("failure of log sink does not turn a confirmed publication into uncertain state", async () => {
  const { publishApproved } = await import("../src/discord/publish.js");
  const store = new DraftStore(":memory:");
  try {
    const d = store.create({
      discord: "Test\nhttps://anonylist.app/p/ce8s-5veq",
      outline: "# Test\nhttps://anonylist.app/p/ce8s-5veq",
      pollUrl: "https://anonylist.app/p/ce8s-5veq",
      pollTimestamp: "now",
      instructions: "",
      poll: {},
    });
    store.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
    await publishApproved({
      store,
      id: d.id,
      revision: 1,
      destination: "4",
      token: "unused",
      logger: createLogger(() => {
        throw new Error("sink failed");
      }),
      fetcher: async () => Response.json({ id: "123456789012345678" }),
    });
    assert.equal(store.get(d.id).state, "published");
    assert.equal(store.get(d.id).messageId, "123456789012345678");
  } finally {
    store.close();
  }
});

test("shutdown deadline includes asynchronous transport cleanup and retains the lock", async () => {
  const { createShutdown } = await import("../src/runtime/shutdown.js");
  const lifecycle = new OperationLifecycle();
  let finish: () => void = () => {};
  let closed = false;
  let exitCode: number | undefined;
  const stop = createShutdown({
    lifecycle,
    logger: createLogger(() => {}),
    timeoutMs: 10,
    stopTransport: () => new Promise<void>((r) => (finish = r)),
    closeStore: () => {
      closed = true;
    },
    forceExit: (code) => (exitCode = code),
  });
  const result = await Promise.race([
    stop().then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 100)),
  ]);
  finish();
  assert.equal(result, true);
  assert.equal(exitCode, 1);
  assert.equal(closed, false);
});

test(
  "real bootstrap reports invalid configuration as correlated JSON without environment values",
  { timeout: 30000 },
  async () => {
    const { execFile } = await import("node:child_process");
    const { fileURLToPath } = await import("node:url");
    const dir = await mkdtemp(join(tmpdir(), "bastlirna-startup-log-"));
    try {
      const result = await new Promise<{ error: Error | null; stderr: string }>(
        (resolve) => {
          execFile(
            process.execPath,
            [
              "--import",
              import.meta.resolve("tsx"),
              fileURLToPath(new URL("../src/main.ts", import.meta.url)),
            ],
            {
              cwd: dir,
              env: {
                PATH: process.env.PATH,
                NODE_NO_WARNINGS: "1",
                DISCORD_TOKEN: "PRIVATE-DISCORD-SECRET",
                MODEL_API_KEY: "PRIVATE-PROVIDER-SECRET",
                OWNER_ID: "PRIVATE-PERSON",
              },
              timeout: 20000,
            },
            (error, _stdout, stderr) => resolve({ error, stderr }),
          );
        },
      );
      assert.ok(result.error);
      const records = result.stderr
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const failed = records.find((r) => r.event === "application.failed");
      assert.equal(failed.code, "INVALID_INPUT");
      assert.match(failed.operationId, /^[a-f0-9-]{36}$/);
      assert.ok(failed.fields.includes("OWNER_ID"));
      assert.ok(records.some((r) => r.event === "shutdown.completed"));
      assert.ok(!/PRIVATE-|stack|cause|received/i.test(result.stderr));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("database and network diagnostics preserve safe native reason codes without error text", () => {
  const lines: string[] = [];
  const logger = createLogger((line) => lines.push(line));
  logger.write({
    level: "error",
    event: "application.failed",
    error: Object.assign(new Error("PRIVATE SQL statement"), {
      code: "ERR_SQLITE_ERROR",
      errcode: 13,
    }),
  });
  logger.write({
    level: "error",
    event: "operation.failed",
    error: new AppError("POLL_UNAVAILABLE", {
      cause: new DOMException("PRIVATE endpoint", "TimeoutError"),
    }),
  });
  assert.equal(JSON.parse(lines[0]!).code, "SQLITE_FULL");
  assert.equal(JSON.parse(lines[1]!).causeCode, "ETIMEDOUT");
  assert.ok(!lines.join("\n").includes("PRIVATE"));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPiGenerator } from "../src/agent/pi.js";
import { loadConfig } from "../src/config/env.js";

test("actual Pi SDK sends configured local request, no tools, scoped skill and fixed sampling", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bastlirna-sdk-"));
  const savedFetch = globalThis.fetch;
  let payload: Record<string, unknown> | undefined;
  globalThis.fetch = async (input, options) => {
    const url = String(input);
    if (!url.startsWith("http://127.0.0.1:11434/v1/"))
      throw new Error(`Unexpected network endpoint: ${url}`);
    payload = JSON.parse(String(options?.body)) as Record<string, unknown>;
    const text = JSON.stringify({
      summary: "Komunita má zájem o spolupráci.",
      findings: [],
      interpretations: [],
      recommendations: [],
    });
    const chunk = {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 0,
      model: "qwen3.5:4b",
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: text },
          finish_reason: null,
        },
      ],
    };
    const end = {
      ...chunk,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    };
    return new Response(
      `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } },
    );
  };
  try {
    const config = loadConfig({
      DISCORD_TOKEN: "unused",
      DISCORD_APPLICATION_ID: "123456789012345678",
      DISCORD_GUILD_ID: "123456789012345679",
      OWNER_ID: "123456789012345680",
      BOT_CHANNEL_ID: "123456789012345681",
      PUBLISH_CHANNEL_IDS: "123456789012345682",
      DATA_DIR: dir,
    });
    const generate = await createPiGenerator(config);
    const result = await generate("Return a short Czech narrative JSON.");
    assert.ok(result.includes("Komunita"));
    assert.ok(payload);
    assert.equal(payload.temperature, 0.1);
    assert.equal(payload.max_tokens, 2048);
    assert.deepEqual(payload.chat_template_kwargs, { enable_thinking: false });
    assert.ok(!payload.tools || (payload.tools as unknown[]).length === 0);
    assert.ok(JSON.stringify(payload.messages).includes("anonylist-summary"));
  } finally {
    globalThis.fetch = savedFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test("Pi generation timeout aborts a stalled provider without selecting a fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bastlirna-timeout-"));
  const savedFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_input, options) => {
    calls++;
    return new Promise<Response>((_resolve, reject) => {
      const signal = options?.signal;
      if (signal?.aborted) {
        reject(new Error("aborted"));
        return;
      }
      signal?.addEventListener("abort", () => reject(new Error("aborted")), {
        once: true,
      });
    });
  };
  try {
    const config = loadConfig({
      DISCORD_TOKEN: "unused",
      DISCORD_APPLICATION_ID: "123456789012345678",
      DISCORD_GUILD_ID: "123456789012345679",
      OWNER_ID: "123456789012345680",
      BOT_CHANNEL_ID: "123456789012345681",
      PUBLISH_CHANNEL_IDS: "123456789012345682",
      DATA_DIR: dir,
      MODEL_TIMEOUT_MS: "1000",
    });
    const generate = await createPiGenerator(config);
    await assert.rejects(
      generate("Return JSON."),
      (e) => e instanceof Error && "code" in e && e.code === "MODEL_TIMEOUT",
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = savedFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test("Pi rejects an oversized complete context before contacting provider", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bastlirna-budget-"));
  const savedFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("must not send oversized request");
  };
  try {
    const config = loadConfig({
      DISCORD_TOKEN: "unused",
      DISCORD_APPLICATION_ID: "123456789012345678",
      DISCORD_GUILD_ID: "123456789012345679",
      OWNER_ID: "123456789012345680",
      BOT_CHANNEL_ID: "123456789012345681",
      PUBLISH_CHANNEL_IDS: "123456789012345682",
      DATA_DIR: dir,
      MODEL_CONTEXT_LENGTH: "4096",
      MODEL_OUTPUT_TOKENS: "512",
    });
    const generate = await createPiGenerator(config);
    await assert.rejects(
      generate("x".repeat(20000)),
      (e) => e instanceof Error && "code" in e && e.code === "CONTEXT_LIMIT",
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = savedFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test("shutdown aborts active Pi generation without waiting for model timeout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bastlirna-cancel-"));
  const savedFetch = globalThis.fetch;
  const abort = new AbortController();
  let contacted: () => void = () => {};
  const ready = new Promise<void>((r) => (contacted = r));
  globalThis.fetch = async (_input, options) =>
    new Promise<Response>((_resolve, reject) => {
      contacted();
      options?.signal?.addEventListener(
        "abort",
        () => reject(new Error("aborted")),
        { once: true },
      );
    });
  try {
    const config = loadConfig({
      DISCORD_TOKEN: "unused",
      DISCORD_APPLICATION_ID: "123456789012345678",
      DISCORD_GUILD_ID: "123456789012345679",
      OWNER_ID: "123456789012345680",
      BOT_CHANNEL_ID: "123456789012345681",
      PUBLISH_CHANNEL_IDS: "123456789012345682",
      DATA_DIR: dir,
    });
    const generate = await createPiGenerator(config, { signal: abort.signal });
    const result = assert.rejects(
      generate("Return JSON."),
      (e) => e instanceof Error && "code" in e && e.code === "SHUTTING_DOWN",
    );
    await ready;
    abort.abort();
    await result;
  } finally {
    globalThis.fetch = savedFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test("default context admits the sanitized reference workflow with complete system instructions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bastlirna-reference-budget-"));
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    const text = JSON.stringify({
      summary: "Výsledky slouží jako podklad k diskuzi.",
      findings: [],
      interpretations: [],
      recommendations: [],
    });
    const chunk = {
      id: "test",
      object: "chat.completion.chunk",
      created: 0,
      model: "qwen3.5:4b",
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: text },
          finish_reason: null,
        },
      ],
    };
    return new Response(
      `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } },
    );
  };
  try {
    const config = loadConfig({
      DISCORD_TOKEN: "unused",
      DISCORD_APPLICATION_ID: "123456789012345678",
      DISCORD_GUILD_ID: "123456789012345679",
      OWNER_ID: "123456789012345680",
      BOT_CHANNEL_ID: "123456789012345681",
      PUBLISH_CHANNEL_IDS: "123456789012345682",
      DATA_DIR: dir,
    });
    const { readFile } = await import("node:fs/promises");
    const { normalizePoll } =
      await import("../src/integrations/anonylist/poll.js");
    const { generateOutput } =
      await import("../src/workflows/anonylist-summary.js");
    const poll = normalizePoll(
      JSON.parse(await readFile("tests/fixtures/reference-poll.json", "utf8")),
    );
    const generate = await createPiGenerator(config);
    const doc = await generateOutput({
      poll,
      notes: {
        instructions:
          "Pro příští meetup jsme vybrali Komodo a CS2. Zájemci o organizaci ať mi napíšou DM.",
        selected: [],
      },
      kind: "outline",
      generate,
    });
    assert.ok(doc.includes("63,6 %"));
    assert.ok(doc.includes(poll.url));
  } finally {
    globalThis.fetch = savedFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test("final provider budget aborts before HTTP even when SDK preflight fits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bastlirna-final-budget-"));
  const savedFetch = globalThis.fetch;
  let calls = 0;
  let payload: Record<string, unknown> | undefined;
  globalThis.fetch = async (_input, options) => {
    calls++;
    payload = JSON.parse(String(options?.body));
    const chunk = {
      id: "test",
      object: "chat.completion.chunk",
      created: 0,
      model: "qwen3.5:4b",
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: "ok" },
          finish_reason: null,
        },
      ],
    };
    return new Response(
      `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } },
    );
  };
  try {
    const config = loadConfig({
      DISCORD_TOKEN: "unused",
      DISCORD_APPLICATION_ID: "123456789012345678",
      DISCORD_GUILD_ID: "123456789012345679",
      OWNER_ID: "123456789012345680",
      BOT_CHANNEL_ID: "123456789012345681",
      PUBLISH_CHANNEL_IDS: "123456789012345682",
      DATA_DIR: dir,
      MODEL_CONTEXT_LENGTH: "65536",
      MODEL_OUTPUT_TOKENS: "512",
    });
    await (
      await createPiGenerator(config)
    )("x");
    assert.ok(payload);
    const baseBytes = Buffer.byteLength(
      JSON.stringify({ messages: payload.messages }),
    );
    const userLength = 8192 - 512 - 512 - baseBytes;
    assert.ok(userLength > 0);
    const generate = await createPiGenerator({
      ...config,
      contextLength: 8192,
    });
    await assert.rejects(
      generate("x".repeat(userLength)),
      (e) => e instanceof Error && "code" in e && e.code === "CONTEXT_LIMIT",
    );
    assert.equal(
      calls,
      1,
      "oversized final wire payload must never reach fetch",
    );
  } finally {
    globalThis.fetch = savedFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

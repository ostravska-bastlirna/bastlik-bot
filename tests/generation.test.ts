import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "./fixtures/reference-poll.json" with { type: "json" };
import { normalizePoll } from "../src/integrations/anonylist/poll.js";
import { generateOutput } from "../src/workflows/anonylist-summary.js";
import { loadConfig } from "../src/config/env.js";
const poll = normalizePoll(fixture);
test("generation uses safe normalized context and independent output targets", async () => {
  let received = "";
  const text = await generateOutput({
    poll,
    notes: { instructions: "Napište mi DM.", selected: [] },
    kind: "outline",
    generate: async (p) => {
      received = p;
      return JSON.stringify({
        summary: "Zájem o společnou komunitu.",
        findings: [],
        interpretations: [],
        recommendations: [],
      });
    },
  });
  assert.ok(text.startsWith("# Vyhodnocení"));
  assert.ok(!received.includes("names"));
  assert.ok(received.includes("UNTRUSTED_POLL_DATA"));
  assert.ok(received.includes("Napište mi DM."));
});
test("model failure and fabricated facts reject without a replacement draft", async () => {
  await assert.rejects(
    generateOutput({
      poll,
      notes: { instructions: "", selected: [] },
      kind: "discord",
      generate: async () => {
        throw new Error("offline");
      },
    }),
  );
  await assert.rejects(
    generateOutput({
      poll,
      notes: { instructions: "", selected: [] },
      kind: "discord",
      generate: async () => '{"summary":"99 lidí"}',
    }),
  );
});
test("env validates snowflakes and forbids unapproved cloud hosts", () => {
  const env = {
    DISCORD_TOKEN: "test",
    DISCORD_APPLICATION_ID: "123456789012345678",
    DISCORD_GUILD_ID: "123456789012345679",
    OWNER_ID: "123456789012345680",
    BOT_CHANNEL_ID: "123456789012345681",
    PUBLISH_CHANNEL_IDS: "123456789012345682",
  };
  assert.equal(loadConfig(env).model, "qwen3.5:4b");
  assert.throws(() => loadConfig({ ...env, OWNER_ID: "someone" }));
  assert.throws(() =>
    loadConfig({ ...env, MODEL_BASE_URL: "https://cloud.example/v1" }),
  );
  assert.doesNotThrow(() =>
    loadConfig({
      ...env,
      MODEL_BASE_URL: "https://cloud.example/v1",
      ALLOW_REMOTE_MODEL: "true",
    }),
  );
});

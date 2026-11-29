import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "./fixtures/reference-poll.json" with { type: "json" };
import {
  parsePollUrl,
  normalizePoll,
  fetchPoll,
} from "../src/integrations/anonylist/poll.js";

test("reference poll uses question denominators, stable ties, authoritative counts, no names", () => {
  const raw = structuredClone(fixture);
  raw.questions[0]!.options[0]!.names = ["Private person"] as never[];
  const p = normalizePoll(raw);
  assert.equal(p.participants, 13);
  assert.equal(p.questions.length, 10);
  const q = p.questions[2]!;
  assert.equal(q.ranked[0]!.count, 7);
  assert.equal(q.ranked[0]!.percent, (7 / 11) * 100);
  assert.deepEqual(
    q.ranked.filter((o) => o.count === 5).map((o) => o.text),
    [
      "LoRa SOS síť pro seniory",
      "NFC budík, který lze vypnout pouze NFC tagem mimo ložnici",
    ],
  );
  assert.equal(q.ranked[1]!.tied, true);
  assert.equal(p.closedQuestions, 10);
  assert.ok(!JSON.stringify(p).includes("names"));
  assert.ok(!JSON.stringify(p).includes("Private person"));
  assert.ok(p.questions[0]!.options.reduce((n, o) => n + o.percent, 0) > 100);
});
test("strict origin and URL validation", () => {
  assert.equal(parsePollUrl("https://anonylist.app/p/ce8s-5veq"), "ce8s-5veq");
  for (const u of [
    "http://anonylist.app/p/ce8s-5veq",
    "https://evil.test/p/ce8s-5veq",
    "https://anonylist.app@evil.test/p/ce8s-5veq",
    "https://anonylist.app/p/../admin",
    "https://anonylist.app/p/ce8s-5veq?x=1",
  ])
    assert.throws(() => parsePollUrl(u));
});
test("zero denominators and empty polls are safe; missing results and malformed counts fail", () => {
  const raw = structuredClone(fixture);
  raw.voters = 0;
  raw.questions = [];
  assert.equal(normalizePoll(raw).participants, 0);
  const z = structuredClone(fixture);
  z.questions[0]!.voters = 0;
  z.questions[0]!.options.forEach((o) => (o.count = 0));
  assert.equal(normalizePoll(z).questions[0]!.options[0]!.percent, 0);
  const no = structuredClone(fixture);
  no.can.seeResults = false;
  assert.throws(() => normalizePoll(no));
  const bad = structuredClone(fixture);
  bad.questions[0]!.options[0]!.count = -1;
  assert.throws(() => normalizePoll(bad));
  assert.throws(() => normalizePoll({}));
});
test("bounded transient retry, permanent failure, no redirects, malformed body", async () => {
  let calls = 0;
  const p = await fetchPoll({
    url: "https://anonylist.app/p/ce8s-5veq",
    retryDelayMs: 0,
    fetcher: async (_u, opts) => {
      assert.equal(opts?.redirect, "error");
      calls++;
      return calls === 1
        ? new Response("", { status: 429 })
        : Response.json(fixture);
    },
  });
  assert.equal(calls, 2);
  assert.equal(p.participants, 13);
  await assert.rejects(
    fetchPoll({
      url: "https://anonylist.app/p/ce8s-5veq",
      fetcher: async () => new Response("", { status: 404 }),
    }),
  );
  await assert.rejects(
    fetchPoll({
      url: "https://anonylist.app/p/ce8s-5veq",
      fetcher: async () => Response.json({}),
    }),
  );
});
test("unknown compatible fields are tolerated but never enter normalized state", () => {
  const raw = { ...fixture, privateExtra: "not for storage" };
  const p = normalizePoll(raw);
  assert.ok(!JSON.stringify(p).includes("privateExtra"));
  assert.equal(p.participants, 13);
});
test("API retry budget and timeout are bounded without logging response data", async () => {
  let attempts = 0;
  await assert.rejects(
    fetchPoll({
      url: "https://anonylist.app/p/ce8s-5veq",
      retries: 2,
      retryDelayMs: 0,
      fetcher: async () => {
        attempts++;
        throw new Error("timeout");
      },
    }),
  );
  assert.equal(attempts, 3);
  attempts = 0;
  await assert.rejects(
    fetchPoll({
      url: "https://anonylist.app/p/ce8s-5veq",
      retries: 2,
      retryDelayMs: 0,
      fetcher: async () => {
        attempts++;
        return new Response("", { status: 403 });
      },
    }),
  );
  assert.equal(attempts, 1);
});

test(
  "shutdown cancellation stops an in-flight poll fetch without retrying",
  { timeout: 3000 },
  async () => {
    const controller = new AbortController();
    let started: () => void = () => {};
    const ready = new Promise<void>((r) => (started = r));
    let attempts = 0;
    const pending = fetchPoll({
      url: "https://anonylist.app/p/ce8s-5veq",
      signal: controller.signal,
      fetcher: async (_url, options) =>
        new Promise<Response>((_resolve, reject) => {
          attempts++;
          started();
          options?.signal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        }),
    });
    const rejected = assert.rejects(
      pending,
      (e) => e instanceof Error && "code" in e && e.code === "SHUTTING_DOWN",
    );
    await ready;
    controller.abort();
    await rejected;
    assert.equal(attempts, 1);
  },
);

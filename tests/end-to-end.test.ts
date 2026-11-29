import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "./fixtures/reference-poll.json" with { type: "json" };
import { DraftStore } from "../src/drafts/store.js";
import { PollService } from "../src/workflows/service.js";
import { publishApproved } from "../src/discord/publish.js";
test("simulated full poll workflow preserves independent edits, invalidates approval and records one send", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json(fixture);
  const store = new DraftStore(":memory:");
  let generation = 0;
  const generate = async () => {
    generation++;
    return JSON.stringify({
      summary: "Výsledky ukazují zájem o spolupráci.",
      findings: [],
      interpretations: [],
      recommendations: [],
    });
  };
  try {
    const service = new PollService(store, generate, {
      timeoutMs: 1000,
      retries: 0,
    });
    const d = await service.create({
      url: "https://anonylist.app/p/ce8s-5veq",
      instructions: "Vybrali jsme Komodo a CS2. Napište mi DM.",
      selected: ["Komodo", "CS2"],
    });
    assert.equal(generation, 2);
    assert.ok(d.outline.includes("4 | Vybráno"));
    assert.ok(d.discord.includes("Napište mi DM."));
    store.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
    const edited = service.edit({
      id: d.id,
      revision: 1,
      field: "discord",
      text: d.discord.replace("Vyhodnocení ankety", "Výsledky ankety"),
    });
    assert.equal(edited.outline, d.outline);
    assert.equal(edited.state, "draft");
    const regenerated = await service.regenerate({
      id: d.id,
      field: "outline",
    });
    assert.equal(generation, 3);
    assert.equal(regenerated.discord, edited.discord);
    store.approve({
      id: d.id,
      revision: regenerated.revision,
      destination: "4",
      actor: "1",
    });
    let sends = 0;
    await publishApproved({
      store,
      id: d.id,
      revision: regenerated.revision,
      destination: "4",
      token: "unused",
      fetcher: async () => {
        sends++;
        return Response.json({ id: "123456789012345678" });
      },
    });
    assert.equal(sends, 1);
    assert.equal(store.get(d.id).state, "published");
    assert.equal(store.get(d.id).messageId, "123456789012345678");
  } finally {
    globalThis.fetch = originalFetch;
    store.close();
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { DraftStore } from "../src/drafts/store.js";
import { publishApproved } from "../src/discord/publish.js";
const content = {
  discord: "Shrnutí\nhttps://anonylist.app/p/ce8s-5veq",
  outline: "# Vyhodnocení\n\nhttps://anonylist.app/p/ce8s-5veq",
  pollUrl: "https://anonylist.app/p/ce8s-5veq",
  pollTimestamp: "now",
  instructions: "",
  poll: {},
};
test("publication sends exact approved body with mentions disabled and no retry", async () => {
  const store = new DraftStore(":memory:");
  const d = store.create(content);
  store.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
  let calls = 0;
  await publishApproved({
    store,
    id: d.id,
    revision: 1,
    destination: "4",
    token: "secret",
    fetcher: async (_u, o) => {
      calls++;
      const body = JSON.parse(
        (o!.body as FormData).get("payload_json") as string,
      );
      assert.equal(body.content, content.discord);
      assert.deepEqual(body.allowed_mentions, { parse: [] });
      return Response.json({ id: "123456789012345678" });
    },
  });
  assert.equal(store.get(d.id).messageId, "123456789012345678");
  await assert.rejects(
    publishApproved({
      store,
      id: d.id,
      revision: 1,
      destination: "4",
      token: "secret",
    }),
  );
  assert.equal(calls, 1);
  store.close();
});
test("unknown outcome persists and cannot be retried", async () => {
  const store = new DraftStore(":memory:");
  const d = store.create(content);
  store.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
  let calls = 0;
  const params = {
    store,
    id: d.id,
    revision: 1,
    destination: "4",
    token: "secret",
    fetcher: async () => {
      calls++;
      throw new Error("lost response");
    },
  };
  await assert.rejects(publishApproved(params));
  await assert.rejects(publishApproved(params));
  assert.equal(calls, 1);
  assert.equal(store.get(d.id).state, "uncertain");
  store.close();
});

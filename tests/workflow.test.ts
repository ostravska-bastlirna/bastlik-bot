import assert from "node:assert/strict";
import { test } from "node:test";
import { DraftStore } from "../src/drafts/store.js";
import { authorize } from "../src/auth/policy.js";
const content = {
  discord: "Shrnutí\nhttps://anonylist.app/p/ce8s-5veq",
  outline: "# Vyhodnocení\n\nText",
  pollUrl: "https://anonylist.app/p/ce8s-5veq",
  pollTimestamp: "2026-11-27T00:00:00Z",
  instructions: "Komodo a CS2",
  poll: {},
};
test("owner guild source and destination policy fails closed", () => {
  const policy = {
    ownerId: "1",
    guildId: "2",
    sourceChannelId: "3",
    publishChannelIds: ["4"],
  };
  assert.doesNotThrow(() =>
    authorize({
      policy,
      userId: "1",
      guildId: "2",
      channelId: "3",
      destination: "4",
    }),
  );
  for (const override of [
    { userId: "9" },
    { guildId: "9" },
    { channelId: "4" },
    { destination: "9" },
  ])
    assert.throws(() =>
      authorize({
        policy,
        userId: "1",
        guildId: "2",
        channelId: "3",
        ...override,
      }),
    );
});
test("approval binds revision and destination; edit invalidates it; rejection prevents send", () => {
  const s = new DraftStore(":memory:");
  const d = s.create(content);
  const a = s.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
  assert.equal(a.revision, 1);
  s.edit({ id: d.id, revision: 1, field: "discord", text: "Nový text" });
  assert.throws(() => s.reserve({ id: d.id, revision: 2, destination: "4" }));
  assert.throws(() =>
    s.approve({ id: d.id, revision: 1, destination: "4", actor: "1" }),
  );
  s.approve({ id: d.id, revision: 2, destination: "4", actor: "1" });
  assert.throws(() => s.reserve({ id: d.id, revision: 2, destination: "5" }));
  s.reject(d.id);
  assert.throws(() =>
    s.approve({ id: d.id, revision: 2, destination: "4", actor: "1" }),
  );
  s.close();
});
test("atomic publication reservation prevents duplicates and unknown network result is not retried", () => {
  const s = new DraftStore(":memory:");
  const d = s.create(content);
  s.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
  s.reserve({ id: d.id, revision: 1, destination: "4" });
  assert.throws(() => s.reserve({ id: d.id, revision: 1, destination: "4" }));
  assert.throws(() =>
    s.edit({ id: d.id, revision: 1, field: "discord", text: "Changed" }),
  );
  s.uncertain(d.id);
  assert.equal(s.get(d.id).state, "uncertain");
  assert.throws(() => s.reserve({ id: d.id, revision: 1, destination: "4" }));
  s.close();
});
test("successful publication stores message ID and immutable content", () => {
  const s = new DraftStore(":memory:");
  const d = s.create(content);
  s.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
  s.reserve({ id: d.id, revision: 1, destination: "4" });
  s.published({ id: d.id, messageId: "123" });
  assert.equal(s.get(d.id).messageId, "123");
  assert.equal(s.get(d.id).state, "published");
  assert.throws(() => s.reject(d.id));
  s.close();
});

test("destination changes replace approval and previous destination cannot publish", () => {
  const s = new DraftStore(":memory:");
  const d = s.create(content);
  s.approve({ id: d.id, revision: 1, destination: "4", actor: "1" });
  s.approve({ id: d.id, revision: 1, destination: "5", actor: "1" });
  assert.throws(() => s.reserve({ id: d.id, revision: 1, destination: "4" }));
  assert.equal(
    s.reserve({ id: d.id, revision: 1, destination: "5" }).destination,
    "5",
  );
  s.close();
});

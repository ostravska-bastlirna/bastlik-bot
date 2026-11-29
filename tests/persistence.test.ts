import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { DraftStore } from "../src/drafts/store.js";
test("restart recovers uncertain sends and preserves immutable revisions and audit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bastlirna-db-"));
  const path = join(dir, "db.sqlite");
  try {
    let store = new DraftStore(path);
    const d = store.create({
      discord: "Původní",
      outline: "# Test",
      pollUrl: "https://anonylist.app/p/ce8s-5veq",
      pollTimestamp: "now",
      instructions: "",
      poll: {},
    });
    store.edit({ id: d.id, revision: 1, field: "discord", text: "Nový" });
    store.approve({ id: d.id, revision: 2, destination: "4", actor: "owner" });
    store.reserve({ id: d.id, revision: 2, destination: "4" });
    store.close();
    store = new DraftStore(path);
    assert.equal(store.get(d.id).state, "uncertain");
    assert.equal(store.get(d.id).discord, "Nový");
    assert.throws(() =>
      store.reserve({ id: d.id, revision: 2, destination: "4" }),
    );
    store.close();
    const db = new DatabaseSync(path);
    const original = db
      .prepare("SELECT body FROM revisions WHERE id=? AND revision=1")
      .get(d.id);
    assert.equal(JSON.parse(String(original!.body)).discord, "Původní");
    assert.equal(
      db.prepare("SELECT actor FROM audit WHERE event='approved'").get()!.actor,
      "owner",
    );
    assert.equal(
      db
        .prepare("SELECT event FROM audit WHERE event='recovered-uncertain'")
        .get()?.event,
      "recovered-uncertain",
    );
    const approval = db
      .prepare("SELECT revision,details FROM audit WHERE event='approved'")
      .get();
    assert.equal(approval?.revision, 2);
    assert.equal(JSON.parse(String(approval?.details)).destination, "4");
    db.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

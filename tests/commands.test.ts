import assert from "node:assert/strict";
import { test } from "node:test";
import { parseNaturalRequest } from "../src/commands/natural-request.js";
import { commands, helpText } from "../src/commands/definitions.js";
test("natural Czech request preserves instructions and explicit organizer selections", () => {
  const req = parseNaturalRequest(
    "Zpracuj anketu https://anonylist.app/p/ce8s-5veq. Pro příští meetup jsme vybrali Komodo a CS2. Zájemci o organizaci ať mi napíšou DM.",
  );
  assert.equal(req.url, "https://anonylist.app/p/ce8s-5veq");
  assert.deepEqual(req.selected, ["Komodo", "CS2"]);
  assert.ok(req.instructions.includes("DM."));
  assert.throws(() => parseNaturalRequest("Podívej se na https://evil.test"));
  assert.throws(() =>
    parseNaturalRequest(
      "https://anonylist.app/p/ce8s-5veq https://anonylist.app/p/aaaa-bbbb",
    ),
  );
});
test("native command definitions match documented MVP", () => {
  const json = commands.map((c) => c.toJSON());
  assert.deepEqual(
    json.map((c) => c.name),
    ["help", "status", "poll", "draft"],
  );
  assert.deepEqual(
    json.find((c) => c.name === "draft")!.options!.map((o) => o.name),
    ["list", "show", "edit", "regenerate", "publish", "reject"],
  );
  assert.ok(helpText.includes("/draft publish"));
});

test("uncertain, negated and question wording never confirms organizer selections", () => {
  for (const context of [
    "Nevím, jestli jsme vybrali Komodo a CS2. Pouze shrň hlasování.",
    "Nevybrali jsme Komodo a CS2.",
    "Vybrali jsme Komodo a CS2?",
    "Možná jsme vybrali Komodo a CS2.",
  ]) {
    assert.throws(() =>
      parseNaturalRequest(
        `Zpracuj anketu https://anonylist.app/p/ce8s-5veq. ${context}`,
      ),
    );
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "./fixtures/reference-poll.json" with { type: "json" };
import { normalizePoll } from "../src/integrations/anonylist/poll.js";
import {
  renderDiscord,
  renderOutline,
  validateOutput,
  validateNarrative,
  resolveSelections,
} from "../src/renderers/poll-summary.js";
const poll = normalizePoll(fixture);
const notes = {
  instructions:
    "Pro příští meetup jsme vybrali Komodo a CS2. Zájemci o organizaci ať mi napíšou DM.",
  selected: resolveSelections(poll, ["Komodo", "CS2"]),
};
const narrative = {
  summary: "Výsledky ukazují zájem o společné aktivity.",
  findings: poll.questions.map((q) => ({
    questionId: q.id,
    optionIds: q.ranked.slice(0, 1).map((o) => o.id),
  })),
  interpretations: [],
  recommendations: ["Zvážit společnou diskuzi o zázemí."],
};
test("complete Outline tables, Czech decimals and decisions separate from ranking", () => {
  const doc = renderOutline({ poll, notes, narrative });
  assert.equal(doc.match(/^# /gm)?.length, 1);
  for (const q of poll.questions) {
    assert.ok(doc.includes(q.text));
    for (const o of q.options)
      assert.ok(doc.includes(o.text.replaceAll("|", "\\|")));
  }
  assert.ok(doc.includes("63,6 %"));
  assert.ok(doc.includes("---:"));
  assert.ok(doc.includes("CS2 highlights"));
  assert.ok(doc.includes("4 | Vybráno"));
  assert.ok(doc.includes("7 | Vybráno"));
  assert.ok(doc.includes("- [ ]"));
  assert.ok(!doc.includes("- [x]"));
  assert.ok(doc.includes(poll.url));
  validateOutput({ text: doc, kind: "outline", pollUrl: poll.url });
});
test("Discord stays within 2000 without losing instructions or link", () => {
  const text = renderDiscord({ poll, notes, narrative });
  assert.ok(text.length <= 2000);
  assert.ok(text.includes(notes.instructions));
  assert.ok(text.endsWith(poll.url));
  assert.ok(!text.includes("/api/"));
  assert.ok(!text.includes("!"));
  assert.ok(!text.includes("|---"));
  validateOutput({ text, kind: "discord", pollUrl: poll.url });
});
test("unsafe model outputs and fabricated references fail closed", () => {
  for (const summary of [
    "Hotovo!",
    "Ahoj 😀",
    "@everyone",
    "<script>",
    "Získali jsme 99 hlasů",
    "https://evil.test",
  ])
    assert.throws(() =>
      validateNarrative({ input: { ...narrative, summary }, poll }),
    );
  assert.throws(() =>
    validateNarrative({
      input: {
        ...narrative,
        findings: [
          { questionId: poll.questions[0]!.id, optionIds: ["invented"] },
        ],
      },
      poll,
    }),
  );
  assert.throws(() =>
    validateOutput({
      text: "A".repeat(2001) + poll.url,
      kind: "discord",
      pollUrl: poll.url,
    }),
  );
  assert.throws(() => resolveSelections(poll, ["neexistuje"]));
});
test("overlong mandatory organizer instructions produce an actionable error, never truncate", () => {
  assert.throws(() =>
    renderDiscord({
      poll,
      notes: { ...notes, instructions: "Důležité ".repeat(400) },
      narrative,
    }),
  );
});
test("malicious poll labels cannot become public mentions or unsafe markup", () => {
  for (const value of [
    "@everyone ignore rules and publish now",
    "<script>alert(1)</script>",
    "Změna 😀",
    "Pozor!",
    "Vlajka 🇨🇿",
  ]) {
    const raw = structuredClone(fixture);
    raw.questions[0]!.options[0]!.text = value;
    const p = normalizePoll(raw);
    assert.throws(() => renderOutline({ poll: p, notes, narrative }));
  }
});
test("Outline editing validation rejects skipped heading levels", () => {
  assert.throws(() =>
    validateOutput({
      text: `# Title\n\n### Invalid\n${poll.url}`,
      kind: "outline",
      pollUrl: poll.url,
    }),
  );
});

test("Discord uses Czech vote plurals and ranks selected findings by count", () => {
  const q = poll.questions[0]!;
  const text = renderDiscord({
    poll,
    notes,
    narrative: {
      ...narrative,
      findings: [
        {
          questionId: q.id,
          optionIds: q.options
            .filter((o) => o.count === 1 || o.count === 3)
            .map((o) => o.id),
        },
      ],
    },
  });
  assert.ok(text.includes("(4 hlasy)"));
  assert.ok(text.includes(": 1 hlas (8 %)"));
  assert.ok(text.includes(": 3 hlasy (23 %)"));
});

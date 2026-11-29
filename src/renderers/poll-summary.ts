import { AppError } from "../observability/errors.js";
import { z } from "zod";
import type { Poll } from "../integrations/anonylist/poll.js";
const unsafe =
  /[!<>@]|\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u;
export const assertSafeText = (text: string): void => {
  if (
    unsafe.test(text) ||
    text.includes("```") ||
    /!\[|^\s*#|\[x\]/im.test(text)
  )
    throw new AppError("OUTPUT_INVALID");
};
const narrativeSchema = z
  .object({
    summary: z.string().max(500),
    findings: z
      .array(
        z
          .object({
            questionId: z.string(),
            optionIds: z.array(z.string()).max(3),
          })
          .strict(),
      )
      .max(20),
    interpretations: z
      .array(
        z
          .object({ questionId: z.string(), text: z.string().max(400) })
          .strict(),
      )
      .max(20),
    recommendations: z.array(z.string().max(300)).max(5),
  })
  .strict();
export type Narrative = z.infer<typeof narrativeSchema>;
export type Notes = { instructions: string; selected: string[] };
type RenderParams = { poll: Poll; notes: Notes; narrative: Narrative };
export const validateNarrative = ({
  input,
  poll,
}: {
  input: unknown;
  poll: Poll;
}): Narrative => {
  const n = narrativeSchema.parse(input);
  for (const text of [
    n.summary,
    ...n.interpretations.map((i) => i.text),
    ...n.recommendations,
  ]) {
    assertSafeText(text);
    if (/\d|https?:|www\.|\[[^\]]*\]\(/i.test(text))
      throw new AppError("OUTPUT_INVALID");
  }
  for (const f of n.findings) {
    const q = poll.questions.find((q) => q.id === f.questionId);
    if (!q || f.optionIds.some((id) => !q.options.some((o) => o.id === id)))
      throw new AppError("OUTPUT_INVALID");
  }
  if (
    n.interpretations.some(
      (i) => !poll.questions.some((q) => q.id === i.questionId),
    )
  )
    throw new AppError("OUTPUT_INVALID");
  return n;
};
export const resolveSelections = (poll: Poll, inputs: string[]): string[] =>
  inputs.map((input) => {
    const options = poll.questions.flatMap((q) => q.options);
    const found = options.filter(
      (o) =>
        o.id === input ||
        o.text
          .toLocaleLowerCase("cs")
          .includes(input.toLocaleLowerCase("cs").trim()),
    );
    if (!input.trim() || found.length !== 1)
      throw new AppError("OUTPUT_INVALID");
    return found[0]!.id;
  });
export const numberCs = (n: number, digits = 0): string =>
  new Intl.NumberFormat("cs-CZ", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
const votesCs = (count: number): string => {
  const plural = new Intl.PluralRules("cs-CZ").select(count);
  return `${numberCs(count)} ${plural === "one" ? "hlas" : plural === "few" ? "hlasy" : "hlasů"}`;
};
const cell = (s: string): string =>
  s
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("\n", " ")
    .replaceAll("\r", " ")
    .replace(/([\[\]*_`])/g, "\\$1");
const label = (s: string): string =>
  s
    .replaceAll("\n", " ")
    .replaceAll("\r", " ")
    .replace(/([\\*_`\[\]#|])/g, "\\$1");
const checkInputs = ({ poll, notes }: RenderParams): void => {
  for (const text of [
    poll.title,
    ...poll.questions.flatMap((q) => [q.text, ...q.options.map((o) => o.text)]),
    notes.instructions,
  ])
    assertSafeText(text);
};
export const validateOutput = ({
  text,
  kind,
  pollUrl,
}: {
  text: string;
  kind: "discord" | "outline";
  pollUrl: string;
}): void => {
  if (
    /[!<>@]|\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(
      text,
    ) ||
    text.includes("```") ||
    !text.includes(pollUrl)
  )
    throw new AppError("OUTPUT_INVALID");
  if (
    kind === "discord" &&
    (text.length > 2000 || text.includes("/api/polls/") || /^\|/m.test(text))
  )
    throw new AppError("OUTPUT_INVALID");
  if (kind === "outline") {
    let previous = 0;
    for (const match of text.matchAll(/^(#{1,6}) /gm)) {
      const level = match[1]!.length;
      if (level > previous + 1) throw new AppError("OUTPUT_INVALID");
      previous = level;
    }
  }
  if (
    kind === "outline" &&
    ((text.match(/^# /gm)?.length ?? 0) !== 1 || /^#{4,} /m.test(text))
  )
    throw new AppError("OUTPUT_INVALID");
};
export const renderDiscord = (params: RenderParams): string => {
  checkInputs(params);
  const { poll, notes, narrative } = params;
  const header = `**Vyhodnocení ankety**\n${label(poll.title)}\nÚčast: ${numberCs(poll.participants)}. Otázky: ${poll.questions.length}.`;
  const selected = poll.questions
    .flatMap((q) => q.options)
    .filter((o) => notes.selected.includes(o.id));
  const mandatory = [
    header,
    selected.length
      ? `**Rozhodnutí organizátora**\n${selected.map((o) => `- ${label(o.text)} (${votesCs(o.count)})`).join("\n")}`
      : "",
    notes.instructions ? `**Pokyny organizátora**\n${notes.instructions}` : "",
  ].filter(Boolean);
  const facts = narrative.findings.map((f) => {
    const q = poll.questions.find((q) => q.id === f.questionId)!;
    return `**${label(q.text)}**\n${q.ranked
      .filter((o) => f.optionIds.includes(o.id))
      .map(
        (o) =>
          `- ${label(o.text)}: ${votesCs(o.count)} (${numberCs(o.percent)} %)`,
      )
      .join("\n")}`;
  });
  if (narrative.summary) facts.unshift(`**Shrnutí**\n${narrative.summary}`);
  // Remove whole optional sections, preserving every organizer instruction and every included fact.
  const assemble = (sections: string[]): string =>
    [...mandatory, ...sections, `Kompletní výsledky ankety:\n${poll.url}`].join(
      "\n\n",
    );
  while (facts.length && assemble(facts).length > 2000) facts.pop();
  const text = assemble(facts);
  validateOutput({ text, kind: "discord", pollUrl: poll.url });
  return text;
};
export const renderOutline = (params: RenderParams): string => {
  checkInputs(params);
  const { poll, notes, narrative } = params;
  const date = (n: number): string =>
    new Intl.DateTimeFormat("cs-CZ", {
      timeZone: "Europe/Prague",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(n);
  const sections = [
    `# Vyhodnocení ankety\n\n## Základní informace\n\n- Název: ${label(poll.title)}\n- Vytvořeno: ${date(poll.createdAt)}\n- Poslední úprava: ${date(poll.lastEditedAt)}\n- Data načtena: ${poll.fetchedAt}\n- Účastníci: ${numberCs(poll.participants)}\n- Počet otázek: ${poll.questions.length}\n- Stav: ${poll.locked || poll.frozen ? "uzamčená" : "neuzamčená"}, otevřené otázky: ${poll.openQuestions}, uzavřené: ${poll.closedQuestions}\n- [Původní anketa](${poll.url})`,
    `## Executive summary\n\nInterpretace modelu, určeno ke kontrole organizátorem:\n\n${narrative.summary}`,
    "## Výsledky jednotlivých otázek",
  ];
  for (const q of poll.questions) {
    sections.push(
      `### ${label(q.text)}\n\nRespondenti: ${numberCs(q.respondents)}. Účast v anketě: ${numberCs(q.participation, 1)} %. ${q.multi ? "Více možností" : "Jedna možnost"}. Otázka je ${q.closed ? "uzavřená" : "otevřená"}.\n\n| Odpověď | Hlasy | Podíl | Pořadí | Shoda hlasů |\n| --- | ---: | ---: | ---: | --- |\n${q.ranked.map((o) => `| ${cell(o.text)} | ${numberCs(o.count)} | ${numberCs(o.percent, 1)} % | ${o.rank} | ${o.tied ? "ano" : "ne"} |`).join("\n")}\n\n${
        narrative.interpretations
          .filter((i) => i.questionId === q.id)
          .map((i) => `Interpretace modelu: ${i.text}`)
          .join("\n") ||
        "Interpretace: pořadí vyjadřuje počet hlasů, samo o sobě není rozhodnutím organizátora."
      }`,
    );
  }
  const selections = poll.questions
    .flatMap((q) => q.options)
    .filter((o) => notes.selected.includes(o.id));
  sections.push(
    `## Přijatá rozhodnutí\n\n${notes.instructions ? `Pokyny a kontext poskytnuté organizátorem:\n\n${notes.instructions}` : "Organizátor neuvedl žádná rozhodnutí."}\n\n${selections.length ? "Vybrané odpovědi jsou rozhodnutím organizátora, nikoli tvrzením o nejvyšším počtu hlasů.\n\n| Výběr | Skutečné hlasy | Stav |\n| --- | ---: | --- |\n" + selections.map((o) => `| ${cell(o.text)} | ${numberCs(o.count)} | Vybráno |`).join("\n") : ""}`,
  );
  sections.push(
    `## Navrhované strategické priority\n\nNásledující návrhy modelu nebyly schváleny:\n\n${narrative.recommendations.map((r) => `- ${r}`).join("\n") || "Žádné návrhy."}`,
  );
  sections.push(
    "## Action items\n\n- [ ] Zkontrolovat shrnutí a podklady.\n- [ ] Schválit přesný obsah a cílový kanál pro zveřejnění.",
  );
  sections.push(
    `## Související odkazy\n\n- [Původní anketa](${poll.url})\n- [Datový zdroj Anonylist](https://anonylist.app/api/polls/${poll.id})\n- [Ostravská Bastlírna](https://bastlirna-ostrava.vantuch.dev/)`,
  );
  sections.push(
    "## Metodické poznámky\n\n- Otázky mohou mít různý počet respondentů.\n- Podíl odpovědi je počet hlasů dělený počtem respondentů dané otázky.\n- U více možností může součet podílů překročit 100 %.\n- Nulový jmenovatel znamená podíl 0 %.\n- Pořadí při shodě hlasů zachovává původní pořadí odpovědí.\n- Malý vzorek omezuje zobecnitelnost výsledků.\n- Doporučení nejsou schválená rozhodnutí.\n- Jména hlasujících byla vyloučena.\n- Deklarovaná ochota finančně přispívat není potvrzeným příjmem. Finanční projekce zde nejsou odhadovány.\n- API není doloženo jako verzované veřejné rozhraní.",
  );
  const text = sections.join("\n\n") + "\n";
  validateOutput({ text, kind: "outline", pollUrl: poll.url });
  return text;
};

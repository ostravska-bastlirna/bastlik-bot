import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { loadConfig } from "../src/config/env.js";
import { createPiGenerator } from "../src/agent/pi.js";
import { normalizePoll } from "../src/integrations/anonylist/poll.js";
import { generateOutput } from "../src/workflows/anonylist-summary.js";
try {
  loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
const config = loadConfig();
const generate = await createPiGenerator(config);
const poll = normalizePoll(
  JSON.parse(await readFile("tests/fixtures/reference-poll.json", "utf8")),
);
const out = resolve(config.dataDir, "benchmark");
await mkdir(out, { recursive: true });
for (const kind of ["discord", "outline"] as const) {
  const started = performance.now();
  const result = await generateOutput({
    poll,
    notes: {
      instructions:
        "Pro příští meetup jsme vybrali Komodo a CS2. Zájemci o organizaci ať mi napíšou DM.",
      selected: poll.questions
        .flatMap((q) => q.options)
        .filter((o) => /Komodo|CS2/.test(o.text))
        .map((o) => o.id),
    },
    kind,
    generate,
  });
  await writeFile(resolve(out, `${kind}.md`), result);
  console.info(
    JSON.stringify({
      kind,
      model: config.model,
      latencyMs: Math.round(performance.now() - started),
      hostRssBytes: process.memoryUsage().rss,
      characters: result.length,
    }),
  );
}
console.info(
  "Review Czech quality and semantic accuracy manually. Measure Ollama memory on its host; Node RSS is not model memory.",
);

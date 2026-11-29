import { AppError } from "../observability/errors.js";
import { parsePollUrl } from "../integrations/anonylist/poll.js";
export const parseNaturalRequest = (
  text: string,
): { url: string; instructions: string; selected: string[] } => {
  const urls =
    text.match(/https?:\/\/[^\s<>]+/g)?.map((s) => s.replace(/[.,;)]*$/, "")) ??
    [];
  if (urls.length !== 1) throw new AppError("INVALID_INPUT");
  const url = urls[0]!;
  parsePollUrl(url);
  const instructions = text
    .replace(url, "")
    .replace(/^\s*Zpracuj\s+anketu\s*\.?\s*/iu, "")
    .trim();
  const selected: string[] = [];
  const clauses = instructions.match(/[^.!?\n]+(?:[.!?]|$)/gu) ?? [];
  for (const raw of clauses) {
    const clause = raw.trim();
    if (!/\b(?:nevybrali|nevybral|vybrali|vybral)\b/iu.test(clause)) continue;
    // Do not infer an affirmative decision from a substring in an uncertain/negative/question clause.
    const affirmative =
      /^(?:Pro\s+příští\s+meetup\s+)?(?:jsme\s+vybrali|vybrali\s+jsme|vybral\s+jsem|jsem\s+vybral)\s+([^.!?\n]+)\.?$/iu.exec(
        clause,
      );
    if (!affirmative) throw new AppError("INVALID_INPUT");
    selected.push(
      ...affirmative[1]!
        .split(/\s+a\s+|\s*,\s*/u)
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  return { url, instructions, selected: [...new Set(selected)] };
};

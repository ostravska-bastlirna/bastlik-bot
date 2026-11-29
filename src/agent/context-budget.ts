import { AppError } from "../observability/errors.js";
type ContextBudgetParams = {
  payload: unknown;
  contextLength: number;
  outputTokens: number;
};
export const assertContextBudget = ({
  payload,
  contextLength,
  outputTokens,
}: ContextBudgetParams): number => {
  // Conservative byte-level budget for byte-BPE models such as Qwen. One UTF-8 byte
  // per possible input token, plus a chat framing reserve; no character/token ratio guess.
  const inputBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
  if (inputBytes + outputTokens + 512 > contextLength)
    throw new AppError("CONTEXT_LIMIT");
  return inputBytes;
};

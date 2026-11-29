import { setTimeout as delay } from "node:timers/promises";
import { AppError } from "../../observability/errors.js";
import { z } from "zod";
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const optionSchema = z
  .object({
    id: z.string(),
    text: z.string().max(10000),
    count,
    names: z.array(z.unknown()).optional(),
  })
  .passthrough();
export const pollSchema = z
  .object({
    list: z
      .object({
        guid: z.string().regex(/^[a-z0-9]{4}-[a-z0-9]{4}$/),
        title: z.string().max(10000),
        createdAt: z.number().finite(),
        lastEditedAt: z.number().finite(),
        locked: z.boolean(),
      })
      .passthrough(),
    questions: z
      .array(
        z
          .object({
            id: z.string(),
            text: z.string().max(10000),
            multi: z.boolean(),
            closed: z.boolean(),
            voters: count,
            options: z.array(optionSchema).max(1000),
          })
          .passthrough(),
      )
      .max(200),
    voters: count,
    can: z.object({ seeResults: z.boolean() }).passthrough(),
    frozen: z.boolean(),
  })
  .passthrough();
export type PollOption = {
  id: string;
  text: string;
  count: number;
  percent: number;
  rank: number;
  tied: boolean;
};
export type PollQuestion = {
  id: string;
  text: string;
  multi: boolean;
  closed: boolean;
  respondents: number;
  participation: number;
  options: PollOption[];
  ranked: PollOption[];
};
export type Poll = {
  id: string;
  title: string;
  url: string;
  createdAt: number;
  lastEditedAt: number;
  fetchedAt: string;
  locked: boolean;
  frozen: boolean;
  participants: number;
  openQuestions: number;
  closedQuestions: number;
  questions: PollQuestion[];
};
export const parsePollUrl = (input: string): string => {
  const u = new URL(input);
  if (
    u.origin !== "https://anonylist.app" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !/^\/p\/[a-z0-9]{4}-[a-z0-9]{4}\/?$/.test(u.pathname)
  )
    throw new AppError("INVALID_INPUT");
  return u.pathname.split("/")[2]!;
};
export const normalizePoll = (input: unknown): Poll => {
  const p = pollSchema.parse(input);
  if (!p.can.seeResults) throw new AppError("INVALID_INPUT");
  const questions = p.questions.map((q) => {
    if (
      q.voters > p.voters ||
      q.options.some((o) => o.count > q.voters) ||
      (!q.multi && q.options.reduce((n, o) => n + o.count, 0) > q.voters)
    )
      throw new AppError("INVALID_INPUT");
    const sorted = [...q.options].sort((a, b) => b.count - a.count);
    const options = q.options.map((o) => ({
      id: o.id,
      text: o.text,
      count: o.count,
      percent: q.voters === 0 ? 0 : (o.count / q.voters) * 100,
      rank: sorted.findIndex((x) => x.count === o.count) + 1,
      tied: q.options.filter((x) => x.count === o.count).length > 1,
    }));
    return {
      id: q.id,
      text: q.text,
      multi: q.multi,
      closed: q.closed,
      respondents: q.voters,
      participation: p.voters === 0 ? 0 : (q.voters / p.voters) * 100,
      options,
      ranked: [...options].sort((a, b) => b.count - a.count),
    };
  });
  if (
    new Set(questions.map((q) => q.id)).size !== questions.length ||
    questions.some(
      (q) => new Set(q.options.map((o) => o.id)).size !== q.options.length,
    )
  )
    throw new AppError("INVALID_INPUT");
  return {
    id: p.list.guid,
    title: p.list.title,
    url: `https://anonylist.app/p/${p.list.guid}`,
    createdAt: p.list.createdAt,
    lastEditedAt: p.list.lastEditedAt,
    fetchedAt: new Date().toISOString(),
    locked: p.list.locked,
    frozen: p.frozen,
    participants: p.voters,
    questions,
    openQuestions: questions.filter((q) => !q.closed).length,
    closedQuestions: questions.filter((q) => q.closed).length,
  };
};
type FetchPollParams = {
  url: string;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
};
export const fetchPoll = async ({
  url,
  timeoutMs = 10000,
  retries = 2,
  retryDelayMs = 500,
  fetcher = fetch,
  signal,
}: FetchPollParams): Promise<Poll> => {
  const id = parsePollUrl(url);
  if (signal?.aborted) throw new AppError("SHUTTING_DOWN");
  for (let attempt = 0; attempt <= Math.min(retries, 3); attempt++) {
    let response: Response;
    try {
      response = await fetcher(`https://anonylist.app/api/polls/${id}`, {
        redirect: "error",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
        headers: { accept: "application/json" },
      });
    } catch (error) {
      if (signal?.aborted)
        throw new AppError("SHUTTING_DOWN", { cause: error });
      if (attempt === Math.min(retries, 3))
        throw new AppError("POLL_UNAVAILABLE", { cause: error });
      try {
        await delay(retryDelayMs, undefined, { signal });
      } catch (error) {
        throw new AppError("SHUTTING_DOWN", { cause: error });
      }
      continue;
    }
    if (
      (response.status === 429 || response.status >= 500) &&
      attempt < Math.min(retries, 3)
    ) {
      const retryAfter = Number(response.headers.get("retry-after"));
      await response.body?.cancel();
      try {
        await delay(
          Math.min(
            5000,
            Math.max(
              retryDelayMs,
              Number.isFinite(retryAfter) ? retryAfter * 1000 : 0,
            ),
          ),
          undefined,
          { signal },
        );
      } catch (error) {
        throw new AppError("SHUTTING_DOWN", { cause: error });
      }
      continue;
    }
    if (!response.ok)
      throw Object.assign(new AppError("POLL_UNAVAILABLE"), {
        status: response.status,
      });
    // Stream bound prevents large untrusted payloads from exhausting host memory.
    const reader = response.body?.getReader();
    if (!reader) throw new AppError("INVALID_INPUT");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await reader.read();
      } catch (error) {
        throw new AppError(
          signal?.aborted ? "SHUTTING_DOWN" : "POLL_UNAVAILABLE",
          { cause: error },
        );
      }
      const { done, value } = result;
      if (done) break;
      bytes += value.length;
      if (bytes > 2_000_000) {
        await reader.cancel();
        throw new AppError("INVALID_INPUT");
      }
      chunks.push(value);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new AppError("INVALID_INPUT");
    }
    const p = normalizePoll(raw);
    if (p.id !== id) throw new AppError("INVALID_INPUT");
    return p;
  }
  throw new AppError("POLL_UNAVAILABLE");
};

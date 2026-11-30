import { AppError } from "../observability/errors.js";
import { silentLogger, type Logger } from "../observability/logger.js";
import { z } from "zod";
import type { DraftStore } from "../drafts/store.js";
import { validateOutput } from "../renderers/poll-summary.js";
type PublishParams = {
  store: DraftStore;
  id: string;
  revision: number;
  destination: string;
  token: string;
  fetcher?: typeof fetch;
  logger?: Logger;
};
export const publishApproved = async ({
  store,
  id,
  revision,
  destination,
  token,
  fetcher = fetch,
  logger = silentLogger,
}: PublishParams): Promise<string> => {
  const current = store.get(id);
  validateOutput({
    text: current.discord,
    kind: "discord",
    pollUrl: current.pollUrl,
  });
  validateOutput({
    text: current.outline,
    kind: "outline",
    pollUrl: current.pollUrl,
  });
  const d = store.reserve({ id, revision, destination });
  logger.write({
    level: "info",
    event: "publication.started",
    meta: { draftId: id, revision },
  });
  try {
    const form = new FormData();
    form.set(
      "payload_json",
      JSON.stringify({
        content: d.discord,
        allowed_mentions: { parse: [] },
        nonce: d.id.replaceAll("-", "").slice(0, 24),
        enforce_nonce: true,
        attachments: [{ id: 0, filename: `anketa-${id}-r${revision}.md` }],
      }),
    );
    form.set(
      "files[0]",
      new Blob([d.outline], { type: "text/markdown; charset=utf-8" }),
      `anketa-${id}-r${revision}.md`,
    );
    // Deliberately bypass discord.js REST automatic retries: a failed response can mean a successful send.
    const response = await fetcher(
      `https://discord.com/api/v10/channels/${destination}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bot ${token}` },
        body: form,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok) {
      // Keep only the numeric Discord JSON error code (e.g. 50013 Missing Permissions).
      const body: unknown = await response.json().catch(() => undefined);
      const discordCode =
        body &&
        typeof body === "object" &&
        "code" in body &&
        typeof body.code === "number"
          ? body.code
          : undefined;
      throw Object.assign(new AppError("PUBLICATION_UNCERTAIN"), {
        status: response.status,
        ...(discordCode !== undefined ? { discordCode } : {}),
      });
    }
    const result = z
      .object({ id: z.string().regex(/^\d{17,20}$/) })
      .parse(await response.json());
    store.published({ id, messageId: result.id });
    logger.write({
      level: "info",
      event: "publication.completed",
      meta: { draftId: id, revision, messageId: result.id },
    });
    return result.id;
  } catch (error) {
    logger.write({
      level: "error",
      event: "publication.failed",
      error,
      meta: { draftId: id, revision },
    });
    try {
      store.uncertain(id);
    } catch (stateError) {
      logger.write({
        level: "error",
        event: "publication.failed",
        error: stateError,
        meta: { draftId: id, revision },
      });
    }
    throw new AppError("PUBLICATION_UNCERTAIN", { cause: error });
  }
};

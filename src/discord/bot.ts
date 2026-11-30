import { AppError, publicError } from "../observability/errors.js";
import {
  operationId,
  withOperation,
  silentLogger,
  type Logger,
  type StartupStep,
} from "../observability/logger.js";
import { OperationLifecycle } from "../runtime/lifecycle.js";
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  REST,
  Routes,
  type ChatInputCommandInteraction,
} from "discord.js";
import { authorize } from "../auth/policy.js";
import type { Config } from "../config/env.js";
import { commands, helpText } from "../commands/definitions.js";
import { parseNaturalRequest } from "../commands/natural-request.js";
import type { Draft } from "../drafts/store.js";
import type { PollService } from "../workflows/service.js";
import { publishApproved } from "./publish.js";
const allowedMentions = { parse: [] as never[] };
const preview = (d: Draft) => ({
  content: d.discord,
  allowedMentions,
  files: [
    new AttachmentBuilder(Buffer.from(d.outline, "utf8"), {
      name: `anketa-${d.id}-r${d.revision}.md`,
    }),
    new AttachmentBuilder(
      Buffer.from(
        `ID: ${d.id}\nRevize: ${d.revision}\nStav: ${d.state}\nZdroj: ${d.pollUrl}\nData: ${d.pollTimestamp}\nPokyny: ${d.instructions}`,
      ),
      { name: "navrh-info.txt" },
    ),
  ],
});
type StartBotParams = {
  config: Config;
  service: PollService;
  lifecycle?: OperationLifecycle;
  logger?: Logger;
  onStep?: (step: StartupStep) => void;
};
export const startBot = async ({
  config,
  service,
  lifecycle = new OperationLifecycle(),
  logger = silentLogger,
  onStep,
}: StartBotParams): Promise<Client> => {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
    allowedMentions,
  });
  let busy = false;
  const run = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (busy) throw new AppError("BUSY");
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  };
  const check = (
    userId: string,
    guildId: string | null,
    channelId: string,
    destination?: string,
  ): void =>
    authorize({
      policy: config.policy,
      userId,
      guildId,
      channelId,
      destination,
    });
  const target = async (id: string): Promise<void> => {
    const channel = await client.channels.fetch(id);
    if (
      !channel ||
      !("guildId" in channel) ||
      channel.guildId !== config.policy.guildId ||
      !channel.isTextBased() ||
      channel.isThread()
    )
      throw new AppError("UNSUPPORTED_CHANNEL");
  };
  const status = async (): Promise<string> => {
    let online = false;
    try {
      const response = await fetch(
        `${config.baseUrl.replace(/\/$/, "")}/models`,
        {
          headers: { Authorization: `Bearer ${config.apiKey}` },
          signal: AbortSignal.timeout(3000),
          redirect: "error",
        },
      );
      online = response.ok;
      if (!online)
        logger.write({
          level: "warn",
          event: "dependency.failed",
          error: Object.assign(new AppError("MODEL_FAILED"), {
            status: response.status,
          }),
          meta: { phase: "api" },
        });
    } catch (error) {
      logger.write({
        level: "warn",
        event: "dependency.failed",
        error,
        meta: { phase: "api" },
      });
    }
    return `**Stav**\nDiscord: připojen\nPi SDK: připraven\nModel: ${config.model}\nInference: ${online ? "dostupná" : "nedostupná"}\nZpracování: ${busy ? "probíhá" : "volné"}\nČasové pásmo: Europe/Prague`;
  };
  const draftCommand = async (
    i: ChatInputCommandInteraction,
  ): Promise<void> => {
    const sub = i.options.getSubcommand();
    if (sub === "list") {
      await i.editReply({
        content:
          service.store
            .list()
            .map((d) => `${d.id} · r${d.revision} · ${d.state}`)
            .join("\n")
            .slice(0, 1900) || "Žádné návrhy.",
        allowedMentions,
      });
      return;
    }
    const id = i.options.getString("id", true);
    const d = service.store.get(id);
    if (sub === "show") {
      await i.editReply(preview(d));
      return;
    }
    if (sub === "reject") {
      service.store.reject(id);
      await i.editReply("Návrh byl odmítnut.");
      return;
    }
    if (sub === "publish") {
      const destination = i.options.getChannel("destination", true).id;
      check(i.user.id, i.guildId, i.channelId, destination);
      await target(destination);
      if (!["draft", "approved"].includes(d.state))
        throw new AppError("INVALID_INPUT");
      await i.editReply({
        ...preview(d),
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(`approve:${d.id}:${d.revision}:${destination}`)
              .setLabel("Schválit a zveřejnit")
              .setStyle(ButtonStyle.Danger),
          ),
        ],
      });
      await i.followUp({
        content: `**Kontrola před zveřejněním**\nNávrh ${d.id}, revize ${d.revision}\nCílový kanál: ${destination}\nTlačítko schválí přesný obsah shrnutí i přiloženého dokumentu a odešle je do uvedeného kanálu. Změna návrhu zneplatní toto tlačítko.`,
        flags: MessageFlags.Ephemeral,
        allowedMentions,
      });
      return;
    }
    const field = i.options.getString("field", true);
    if (field !== "discord" && field !== "outline")
      throw new AppError("INVALID_INPUT");
    if (sub === "regenerate") {
      await i.editReply(
        preview(await run(() => service.regenerate({ id, field }))),
      );
      return;
    }
    if (sub === "edit") {
      let text = i.options.getString("text");
      const file = i.options.getAttachment("file");
      if (Boolean(text) === Boolean(file)) throw new AppError("INVALID_INPUT");
      if (file) {
        const url = new URL(file.url);
        if (
          url.protocol !== "https:" ||
          !["cdn.discordapp.com", "media.discordapp.net"].includes(
            url.hostname,
          ) ||
          file.size > 1_000_000
        )
          throw new AppError("INVALID_INPUT");
        const r = await fetch(url, {
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) throw new AppError("INVALID_INPUT");
        const data = await r.arrayBuffer();
        if (data.byteLength > 1_000_000) throw new AppError("INVALID_INPUT");
        text = new TextDecoder("utf-8", { fatal: true }).decode(data);
      }
      if (!text) throw new AppError("INVALID_INPUT");
      const next = service.edit({
        id,
        field,
        revision: i.options.getInteger("revision", true),
        text,
      });
      await i.editReply(preview(next));
    }
  };
  client.on(Events.InteractionCreate, async (i) => {
    if (!i.isChatInputCommand() && !i.isButton()) return;
    const idOperation = operationId();
    const started = performance.now();
    try {
      check(i.user.id, i.guildId, i.channelId ?? "");
      await lifecycle.run(() =>
        withOperation(idOperation, async () => {
          logger.write({
            level: "info",
            event: "operation.started",
            meta: { phase: "interaction" },
          });
          await i.deferReply({ flags: MessageFlags.Ephemeral });
          if (i.isButton()) {
            const [action, id, rev, destination] = i.customId.split(":");
            if (action !== "approve" || !id || !rev || !destination)
              throw new AppError("INVALID_INPUT");
            check(i.user.id, i.guildId, i.channelId ?? "", destination);
            await target(destination);
            service.store.approve({
              id,
              revision: Number(rev),
              destination,
              actor: i.user.id,
            });
            const messageId = await publishApproved({
              store: service.store,
              id,
              revision: Number(rev),
              destination,
              token: config.token,
              logger,
            });
            await i.editReply(`Zveřejněno. ID zprávy: ${messageId}`);
            return;
          }
          if (i.commandName === "help") {
            await i.editReply({ content: helpText, allowedMentions });
            return;
          }
          if (i.commandName === "status") {
            await i.editReply({ content: await status(), allowedMentions });
            return;
          }
          if (i.commandName === "poll") {
            const d = await run(() =>
              service.create({
                url: i.options.getString("url", true),
                instructions: i.options.getString("instructions") ?? "",
                selected:
                  i.options
                    .getString("selected")
                    ?.split(",")
                    .map((s) => s.trim()) ?? [],
              }),
            );
            await i.editReply(preview(d));
            return;
          }
          if (i.commandName === "draft") await draftCommand(i);
        }),
      );
      logger.write({
        level: "info",
        event: "operation.completed",
        operationId: idOperation,
        meta: {
          durationMs: Math.round(performance.now() - started),
          phase: "interaction",
        },
      });
    } catch (error) {
      logger.write({
        level: "error",
        event: "operation.failed",
        operationId: idOperation,
        error,
        meta: {
          durationMs: Math.round(performance.now() - started),
          phase: "interaction",
        },
      });
      const payload = {
        content: publicError(error, idOperation),
        allowedMentions,
        components: [],
      };
      if (i.deferred || i.replied)
        await i.editReply(payload).catch((error) =>
          logger.write({
            level: "error",
            event: "response.failed",
            operationId: idOperation,
            error,
          }),
        );
      else
        await i
          .reply({ ...payload, flags: MessageFlags.Ephemeral })
          .catch((error) =>
            logger.write({
              level: "error",
              event: "response.failed",
              operationId: idOperation,
              error,
            }),
          );
    }
  });
  client.on(Events.MessageCreate, async (message) => {
    if (message.author.bot) return;
    try {
      check(message.author.id, message.guildId, message.channelId);
    } catch {
      return;
    }
    if (!message.content.includes("https://anonylist.app/")) return;
    const idOperation = operationId();
    const started = performance.now();
    try {
      await lifecycle.run(() =>
        withOperation(idOperation, async () => {
          logger.write({
            level: "info",
            event: "operation.started",
            meta: { phase: "message" },
          });
          const d = await run(() =>
            service.create(parseNaturalRequest(message.content)),
          );
          await message.reply({
            ...preview(d),
            allowedMentions: { parse: [], repliedUser: false },
          });
        }),
      );
      logger.write({
        level: "info",
        event: "operation.completed",
        operationId: idOperation,
        meta: {
          durationMs: Math.round(performance.now() - started),
          phase: "message",
        },
      });
    } catch (error) {
      logger.write({
        level: "error",
        event: "operation.failed",
        operationId: idOperation,
        error,
        meta: {
          durationMs: Math.round(performance.now() - started),
          phase: "message",
        },
      });
      await message
        .reply({
          content: publicError(error, idOperation),
          allowedMentions: { parse: [], repliedUser: false },
        })
        .catch((error) =>
          logger.write({
            level: "error",
            event: "response.failed",
            operationId: idOperation,
            error,
          }),
        );
    }
  });
  client.on(Events.Error, (error) =>
    logger.write({
      level: "error",
      event: "gateway.failed",
      operationId: operationId(),
      error,
    }),
  );
  client.once(Events.ClientReady, () =>
    logger.write({
      level: "info",
      event: "gateway.ready",
      operationId: operationId(),
    }),
  );
  client.on(Events.ShardDisconnect, (event) =>
    logger.write({
      level: "warn",
      event: "gateway.disconnected",
      operationId: operationId(),
      meta: { closeCode: event.code },
    }),
  );
  client.on(Events.ShardReconnecting, () =>
    logger.write({
      level: "info",
      event: "gateway.reconnecting",
      operationId: operationId(),
    }),
  );
  client.on(Events.ShardResume, () =>
    logger.write({
      level: "info",
      event: "gateway.resumed",
      operationId: operationId(),
    }),
  );
  try {
    onStep?.("commands");
    await new REST({ version: "10" })
      .setToken(config.token)
      .put(
        Routes.applicationGuildCommands(
          config.applicationId,
          config.policy.guildId,
        ),
        { body: commands.map((c) => c.toJSON()) },
      );
    logger.write({ level: "info", event: "commands.registered" });
    onStep?.("gateway");
    await client.login(config.token);
    return client;
  } catch (error) {
    try {
      await client.destroy();
    } catch (cleanupError) {
      logger.write({
        level: "error",
        event: "gateway.failed",
        error: cleanupError,
      });
    }
    throw error;
  }
};

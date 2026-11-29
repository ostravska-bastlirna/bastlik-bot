import { AppError } from "../observability/errors.js";
import { z } from "zod";
const snowflake = z.string().regex(/^\d{17,20}$/);
const schema = z.object({
  DISCORD_TOKEN: z.string().min(1),
  DISCORD_APPLICATION_ID: snowflake,
  DISCORD_GUILD_ID: snowflake,
  OWNER_ID: snowflake,
  BOT_CHANNEL_ID: snowflake,
  PUBLISH_CHANNEL_IDS: z
    .string()
    .transform((s) =>
      s
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(snowflake).min(1)),
  MODEL_PROVIDER: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/)
    .default("bastlirna-local"),
  MODEL_BASE_URL: z.url().default("http://127.0.0.1:11434/v1"),
  MODEL_ID: z.string().min(1).default("qwen3.5:4b"),
  MODEL_API_KEY: z.string().default("ollama"),
  MODEL_CONTEXT_LENGTH: z.coerce
    .number()
    .int()
    .min(4096)
    .max(262144)
    .default(16384),
  MODEL_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(8192).default(2048),
  MODEL_TEMPERATURE: z.coerce.number().min(0).max(1).default(0.1),
  MODEL_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(600000)
    .default(120000),
  SHUTDOWN_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(25000)
    .default(20000),
  ANONYLIST_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60000)
    .default(10000),
  ANONYLIST_RETRIES: z.coerce.number().int().min(0).max(3).default(2),
  ALLOW_REMOTE_MODEL: z.enum(["true", "false"]).default("false"),
  DATA_DIR: z.string().default("./data"),
});
export const loadConfig = (env: NodeJS.ProcessEnv = process.env) => {
  const e = schema.parse(env);
  const url = new URL(e.MODEL_BASE_URL);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new AppError("CONFIG_INVALID");
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
    e.ALLOW_REMOTE_MODEL !== "true"
  )
    throw new AppError("CONFIG_INVALID");
  if (e.MODEL_OUTPUT_TOKENS >= e.MODEL_CONTEXT_LENGTH)
    throw new AppError("CONFIG_INVALID");
  return {
    token: e.DISCORD_TOKEN,
    applicationId: e.DISCORD_APPLICATION_ID,
    policy: {
      ownerId: e.OWNER_ID,
      guildId: e.DISCORD_GUILD_ID,
      sourceChannelId: e.BOT_CHANNEL_ID,
      publishChannelIds: e.PUBLISH_CHANNEL_IDS,
    },
    provider: e.MODEL_PROVIDER,
    baseUrl: e.MODEL_BASE_URL,
    model: e.MODEL_ID,
    apiKey: e.MODEL_API_KEY,
    contextLength: e.MODEL_CONTEXT_LENGTH,
    outputTokens: e.MODEL_OUTPUT_TOKENS,
    temperature: e.MODEL_TEMPERATURE,
    timeoutMs: e.MODEL_TIMEOUT_MS,
    shutdownTimeoutMs: e.SHUTDOWN_TIMEOUT_MS,
    pollTimeoutMs: e.ANONYLIST_TIMEOUT_MS,
    pollRetries: e.ANONYLIST_RETRIES,
    dataDir: e.DATA_DIR,
  };
};
export type Config = ReturnType<typeof loadConfig>;

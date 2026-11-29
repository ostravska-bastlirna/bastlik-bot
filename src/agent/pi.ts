import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { Config } from "../config/env.js";
import type { Generate } from "../workflows/anonylist-summary.js";
import { assertContextBudget } from "./context-budget.js";
import { AppError } from "../observability/errors.js";
import { silentLogger, type Logger } from "../observability/logger.js";
type GeneratorOptions = { signal?: AbortSignal; logger?: Logger };
export const createPiGenerator = async (
  config: Config,
  { signal, logger = silentLogger }: GeneratorOptions = {},
): Promise<Generate> => {
  const root = process.cwd();
  const agentDir = resolve(config.dataDir, "pi");
  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  const modelRuntime = await ModelRuntime.create({
    authPath: resolve(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  modelRuntime.registerProvider(config.provider, {
    api: "openai-completions",
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    models: [
      {
        id: config.model,
        name: config.model,
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: config.contextLength,
        maxTokens: config.outputTokens,
      },
    ],
  });
  const model = modelRuntime.getModel(config.provider, config.model);
  if (!model) throw new Error("Configured model is not registered in Pi.");
  const texts = await Promise.all(
    [
      "prompts/system.md",
      "prompts/community-context.md",
      "skills/anonylist-summary/SKILL.md",
    ].map((p) => readFile(resolve(root, p), "utf8")),
  );
  return async (prompt) => {
    if (signal?.aborted) throw new AppError("SHUTTING_DOWN");
    let budgetError: unknown;
    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: false },
      retry: { enabled: false, maxRetries: 0 },
      enableAnalytics: false,
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd: root,
      agentDir,
      settingsManager,
      noExtensions: true,
      noContextFiles: true,
      noThemes: true,
      additionalSkillPaths: [resolve(root, "skills")],
      additionalPromptTemplatePaths: [resolve(root, "prompts")],
      skillsOverride: (base) => ({
        ...base,
        skills: base.skills.filter((s) => s.name === "anonylist-summary"),
      }),
      systemPrompt: texts.join("\n\n"),
      extensionFactories: [
        (pi) => {
          pi.on("before_provider_request", (event, ctx) => {
            const payload = {
              ...(event.payload as Record<string, unknown>),
              temperature: config.temperature,
              max_tokens: config.outputTokens,
              chat_template_kwargs: { enable_thinking: false },
            };
            try {
              const inputBytes = assertContextBudget({
                payload,
                contextLength: config.contextLength,
                outputTokens: config.outputTokens,
              });
              logger.write({
                level: "info",
                event: "model.request",
                meta: {
                  inputBytes,
                  contextLength: config.contextLength,
                  outputTokens: config.outputTokens,
                },
              });
            } catch (error) {
              budgetError = error;
              // Pi swallows hook exceptions. Abort the native operation instead.
              ctx.abort();
            }
            return payload;
          });
        },
      ],
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({
      cwd: root,
      agentDir,
      modelRuntime,
      model,
      thinkingLevel: "off",
      tools: [],
      noTools: "all",
      resourceLoader,
      settingsManager,
      sessionManager: SessionManager.create(
        root,
        resolve(agentDir, "sessions"),
      ),
    });
    let expired = false;
    const abort = (): void => {
      void session
        .abort()
        .catch((error) =>
          logger.write({ level: "error", event: "model.failed", error }),
        );
    };
    const timer = setTimeout(() => {
      expired = true;
      abort();
    }, config.timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      if (signal?.aborted) throw new AppError("SHUTTING_DOWN");
      if (session.getActiveToolNames().length)
        throw new Error("Unsafe Pi tool configuration.");
      // Includes effective native Pi system/skill context before any model request.
      assertContextBudget({
        payload: {
          messages: [
            { role: "system", content: session.systemPrompt },
            { role: "user", content: prompt },
          ],
        },
        contextLength: config.contextLength,
        outputTokens: config.outputTokens,
      });
      await session.prompt(prompt);
      if (signal?.aborted) throw new AppError("SHUTTING_DOWN");
      if (expired) throw new AppError("MODEL_TIMEOUT");
      if (budgetError) throw budgetError;
      const text = session.getLastAssistantText();
      if (!text) throw new AppError("MODEL_FAILED");
      return text;
    } catch (error) {
      const failure = signal?.aborted
        ? new AppError("SHUTTING_DOWN")
        : expired
          ? new AppError("MODEL_TIMEOUT")
          : (budgetError ?? error);
      logger.write({
        level: "error",
        event: "model.failed",
        error: failure,
        meta: { phase: "generation" },
      });
      throw failure;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      session.dispose();
    }
  };
};

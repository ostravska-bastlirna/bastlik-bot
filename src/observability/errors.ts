const messages = {
  CONTEXT_LIMIT:
    "Anketa a instrukce přesahují rozpočet kontextu modelu. Zkraťte vstup nebo zvyšte kontext modelu i inference serveru.",
  CONFIG_INVALID: "Konfigurace není platná. Zkontrolujte nastavení prostředí.",
  INSTANCE_ALREADY_RUNNING: "Nad touto databází již běží jiná instance bota.",
  INSTANCE_LOCK_FAILED:
    "Nelze získat provozní zámek. Zkontrolujte přístup k datovému adresáři.",
  SHUTTING_DOWN: "Bot se právě vypíná. Požadavek opakujte po jeho spuštění.",
  MODEL_TIMEOUT: "Vypršel časový limit modelu.",
  MODEL_FAILED:
    "Model není dostupný nebo nevygeneroval použitelnou odpověď. Návrh nebyl změněn.",
  INVALID_INPUT: "Vstup nebo odpověď služby neodpovídá očekávanému formátu.",
  OUTPUT_INVALID:
    "Výstup nesplňuje pravidla formátu, délky nebo odkazů. Upravte obsah návrhu.",
  FORBIDDEN: "Pro tuto akci nemáte oprávnění.",
  DRAFT_CONFLICT:
    "Návrh se změnil nebo tuto akci v jeho stavu nelze provést. Načtěte aktuální návrh.",
  DRAFT_NOT_FOUND: "Návrh nebyl nalezen.",
  APPROVAL_INVALID: "Chybí platné schválení přesného obsahu a kanálu.",
  PUBLICATION_UNCERTAIN:
    "Výsledek odeslání je nejistý. Zkontrolujte cílový kanál. Automatické opakování je zablokované.",
  POLL_UNAVAILABLE: "Anonylist není dostupný nebo vypršel časový limit.",
  BUSY: "Probíhá zpracování jiného požadavku. Zkuste to po jeho dokončení.",
  UNSUPPORTED_CHANNEL: "Cílový kanál není podporovaný kanál tohoto serveru.",
  ATTACHMENT_FAILED:
    "Soubor nelze načíst. Použijte platný UTF-8 dokument do 1 MB.",
  UNEXPECTED_ERROR:
    "Požadavek se nepodařilo zpracovat. Podrobnosti jsou v provozním logu.",
} as const;
export type ErrorCode = keyof typeof messages;
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    options?: ErrorOptions,
  ) {
    super(messages[code], options);
    this.name = "AppError";
  }
}
const nativeCodes = new Set([
  "EACCES",
  "EPERM",
  "ENOENT",
  "ENOSPC",
  "EIO",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "SQLITE_BUSY",
  "SQLITE_LOCKED",
  "ABORT_ERR",
]);
export const diagnosticCode = (error: unknown): string => {
  if (error instanceof AppError && Object.hasOwn(messages, error.code))
    return error.code;
  if (error instanceof Error && error.name === "ZodError")
    return "INVALID_INPUT";
  for (
    let current = error, depth = 0;
    depth < 3 && current instanceof Error;
    depth++, current = current.cause
  ) {
    if (current.name === "TimeoutError") return "ETIMEDOUT";
    if (current.name === "AbortError") return "ABORT_ERR";
    if (
      "errcode" in current &&
      typeof current.errcode === "number" &&
      Number.isInteger(current.errcode) &&
      current.errcode >= 0 &&
      current.errcode <= 65535
    ) {
      const sqliteCodes: Record<number, string> = {
        5: "SQLITE_BUSY",
        6: "SQLITE_LOCKED",
        10: "SQLITE_IOERR",
        11: "SQLITE_CORRUPT",
        13: "SQLITE_FULL",
        14: "SQLITE_CANTOPEN",
        26: "SQLITE_NOTADB",
      };
      const code = sqliteCodes[current.errcode & 255];
      if (code) return code;
    }
    if (
      "code" in current &&
      typeof current.code === "string" &&
      nativeCodes.has(current.code)
    )
      return current.code;
  }
  return "UNEXPECTED_ERROR";
};
/**
 * Safe Discord reason code: a numeric JSON error code from the REST API (for example 50001)
 * or a discord.js error code (for example DisallowedIntents). Messages are never read.
 */
export const discordDiagnosticCode = (
  error: unknown,
): number | string | undefined => {
  for (
    let current = error, depth = 0;
    depth < 4 && current instanceof Error;
    depth++, current = current.cause
  ) {
    const code = "code" in current ? current.code : undefined;
    if (
      "discordCode" in current &&
      typeof current.discordCode === "number" &&
      Number.isInteger(current.discordCode) &&
      current.discordCode >= 0 &&
      current.discordCode <= 999999
    )
      return current.discordCode;
    if (
      current.name.startsWith("DiscordAPIError") &&
      typeof code === "number" &&
      Number.isInteger(code) &&
      code >= 0 &&
      code <= 999999
    )
      return code;
    if (
      typeof code === "string" &&
      /^[A-Za-z]{2,64}$/.test(code) &&
      current.name.endsWith(`[${code}]`)
    )
      return code;
  }
  return undefined;
};
export const publicError = (error: unknown, operationId: string): string =>
  `${error instanceof AppError && Object.hasOwn(messages, error.code) ? messages[error.code] : messages[diagnosticCode(error) === "INVALID_INPUT" ? "INVALID_INPUT" : "UNEXPECTED_ERROR"]}\nKód: ${diagnosticCode(error)}\nID operace: ${operationId}`;

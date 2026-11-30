# Bastlírna Bot

Owner-only Discord poll analysis for Ostravská Bastlírna, built on the Pi SDK. Fetches Anonylist JSON, calculates statistics in TypeScript, generates Czech narrative with a configurable local model, and creates a Discord draft plus a complete Outline-ready Markdown document. SQLite persists review revisions, approvals and publication records; Pi persists model sessions.

No content is published automatically. `/draft publish` previews the exact revision and destination; an explicit confirmation button authorizes the send. Edits invalidate previous approval. An uncertain send outcome cannot be retried automatically.

**Runtime:** Pi SDK owns generation, native skills and session persistence. A small discord.js adapter enforces validated output, mention suppression and explicit publication approval. Pi-chat is not active because its inspected integration did not expose stable hooks for those controls. Generation has no shell, filesystem or network tools.

**Verification status:** offline tests include the actual Pi SDK against a simulated OpenAI stream and the sanitized reference poll. Live Discord publication and Ollama/Qwen generation still require verification on the target host.

## Quick start

Requirements: Docker Engine or Docker Desktop with Docker Compose v2.24+, an existing Ollama-compatible server with `qwen3.5:4b`, and a Discord application. Compose runs only the bot; it does not install Ollama or download models.

```sh
cp .env.example .env
# Fill Discord credentials/IDs and MODEL_BASE_URL (your existing Ollama /v1 endpoint).
docker compose up -d --build
docker compose ps
docker compose logs -f bot
```

`MODEL_BASE_URL` must point to an explicitly configured inference endpoint reachable from the container, for example `https://inference.example.invalid/v1`. Keep real server addresses, network routing, credentials and deployment overrides outside this source repository. Set `ALLOW_REMOTE_MODEL=true` only for the external endpoint you authorize. Compose fixes DATA_DIR to `/app/data` and persists SQLite, Pi sessions and caches in the `bot-data` volume.

The image runs as a non-root user with a read-only application filesystem and a writable data volume. No host port is published. Docker restarts the container unless explicitly stopped; the 30-second stop grace period preserves the application's shutdown deadline. Stop with `docker compose stop`; `docker compose down` retains data. Never use `down --volumes` unless intentionally deleting bot state.

See [.env.example](.env.example) for application settings. Never commit real environment values or operator-specific configuration; they are excluded from the image build context. The Docker setup here is a generic example, not a record of the community deployment.

For native development, install Node >=22.19 (Node 24 recommended) and pnpm 11.6.0, run `pnpm install --frozen-lockfile`, set a reachable MODEL_BASE_URL, then use `pnpm start`. For native loopback inference, use `http://127.0.0.1:11434/v1` and `ALLOW_REMOTE_MODEL=false`. Run native commands from the repository root so prompts and skills are available.

## Owner workflow

In the private `#bot` channel:

```text
Zpracuj anketu https://anonylist.app/p/ce8s-5veq. Pro příští meetup jsme vybrali Komodo a CS2. Zájemci o organizaci ať mi napíšou DM.
```

Natural requests must contain one public Anonylist URL. The small deterministic parser accepts standalone affirmative Czech selection clauses (optionally prefixed with `Pro příští meetup`) using wording such as `jsme vybrali`, `vybrali jsme`, `vybral jsem`, followed by comma-separated names or names separated by `a`. All remaining text is retained as organizer context. For ambiguous names or other wording, use `/poll summary` with explicit `selected` IDs or unique label fragments; the application does not guess decisions from popularity. A failed/ambiguous selection asks for correction instead of inventing it.

The response includes the Discord draft, UTF-8 `.md` file and an info attachment with draft ID/revision/source timestamp. The Markdown includes all questions, all options (including zero votes), tied ranks, respondents, percentages, organizer selections with their actual counts and methodological notes. Organizer context is kept separate from model interpretation and proposals. Financing willingness is never counted as confirmed income; no financial projections are generated.

| Command             | Parameters                                              | Purpose                                                                                        |
| ------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `/help`             | none                                                    | Command discovery and usage                                                                    |
| `/status`           | none                                                    | Gateway, Pi, model endpoint availability and busy state                                        |
| `/poll summary`     | `url`, optional `instructions`, `selected`              | Generate both draft outputs; selected values are comma-separated IDs or unique label fragments |
| `/draft list`       | none                                                    | Most recent 100 drafts, including state                                                        |
| `/draft show`       | `id`                                                    | Download current outputs and revision info                                                     |
| `/draft edit`       | `id`, `field`, `revision`, exactly one of `text`/`file` | Replace full Discord or Outline content; old approval invalidated                              |
| `/draft regenerate` | `id`, `field`                                           | Regenerate only Discord or Outline using the saved sanitized snapshot                          |
| `/draft publish`    | `id`, `destination`                                     | Preview current content and request confirmation for an allowlisted channel                    |
| `/draft reject`     | `id`                                                    | Reject a draft permanently                                                                     |

`field` is `discord` or `outline`. Edit Outline using a UTF-8 `.md` attachment for documents longer than a slash-command text field. Maximum edit attachment size is 1 MB. The original poll link and output style constraints remain mandatory. Publication sends both the Discord summary and its exact Markdown attachment. To change destination, request a new preview. A stale confirmation fails after any content edit.

Only one generation job runs at a time. A second request receives a busy response. Draft edits remain possible during generation; revision checks prevent a late regenerated result from overwriting an edit. API/model failures do not replace existing drafts.

## Runtime safety and diagnostics

Only one process may open a persistent application database. An exclusive SQLite lock is held for the entire DraftStore lifetime, before recovery runs. A second instance fails with `INSTANCE_ALREADY_RUNNING`; the OS releases the lock on normal exit or process death. Keep DATA_DIR on local storage, and never remove its `.lock.sqlite` file while a process is running.

SIGTERM/SIGINT stops admission, cancels poll fetching and model generation, then waits for accepted operations (including publication record writes). The default drain deadline is 20 seconds, configurable with SHUTDOWN_TIMEOUT_MS. On deadline expiry the process exits with code 1 while still holding its lock; any incomplete send is recovered as uncertain on restart. Keep the supervisor stop timeout above the application deadline.

The complete Pi provider payload is checked against MODEL_CONTEXT_LENGTH, including effective system/skill instructions, the requested response budget and a 512-token framing reserve. Admission uses a conservative one-token-per-UTF-8-byte bound for byte-BPE models such as Qwen, not an exact tokenizer count. Inputs are rejected with CONTEXT_LIMIT rather than truncated. This can reject requests that a tokenizer would fit; context must also be configured to the same value on the inference server.

Operational logs are JSON lines on stderr, with event names, stable error codes, safe metadata and a correlated operationId. Discord errors include that same ID. Error messages/stacks, raw payloads, credentials, organizer instructions and voter information are never serialized into these logs. Pi sessions still contain sanitized workflow inputs/outputs and must remain protected separately.

Discord failures add `discordCode`: the numeric Discord JSON error code (for example 50001 Missing Access, 50013 Missing Permissions) or the discord.js code (for example `TokenInvalid`, `DisallowedIntents`). Startup logs a `startup.step` event per step (`config`, `storage`, `model`, `commands`, `gateway`, `heartbeat`), and `application.failed` names the step that failed. Gateway disconnects (`gateway.disconnected` with its `closeCode`), reconnects and resumes are logged.

### Error reporting (Sentry)

Optional. Set these in the private env file:

| Variable             | Purpose                                                                          |
| -------------------- | -------------------------------------------------------------------------------- |
| `SENTRY_DSN`         | Enables reporting. Empty or unset disables it, and `@sentry/node` is not loaded. |
| `SENTRY_ENVIRONMENT` | Environment name, defaults to `NODE_ENV`.                                        |
| `SENTRY_RELEASE`     | Optional release identifier, for example a commit SHA.                           |

Warn and error log records are reported through the structured logger only, with the same safe fields as tags and context, a stable fingerprint (event, code, Discord code or status), and the original stack frames without the error message. Uncaught errors keep their stack but their message text is replaced. Requests, users, breadcrumbs, local variables, host names and PII are never sent; tracing is disabled. Shutdown flushes queued reports for up to 2 seconds, so startup failures arrive before the process exits.

## Development

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
git diff --check
```

Offline tests require no Discord or paid API credentials and never contact production services. They cover deterministic results, privacy, authorization, approval invalidation, duplicate/uncertain sends, process locking, shutdown and safe diagnostics. Discord and model responses are simulated; a passing test does not verify live permissions or inference quality. Hooks run lint-staged and Conventional Commit validation. CI runs formatting, lint, strict type checking, offline tests and build on Node 24.

## Extending the MVP

- **Skills:** add a standard `skills/<name>/SKILL.md` with YAML `name` and `description`; explicitly update the scoped Pi skill allowlist in `src/agent/pi.ts`. Keep deterministic integrations in TypeScript. See [the native skill](skills/anonylist-summary/SKILL.md).
- **Prompts:** reusable style and community files live in `prompts/`; security policy stays in code. Native Pi prompt discovery loads this directory.
- **Commands:** add a native application command in `src/commands/definitions.ts`, route it in the Discord adapter and enforce the actor/guild/source/destination policy before any side effect. Keep help in sync. Non-owner roles are deliberately disabled.
- **Integrations:** add a domain client under `src/integrations/`, inject fetch for tests, normalize external data before model use, and keep credentials/authorization outside prompts.

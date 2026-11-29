# Bastlírna Bot

Extends [the central template](https://github.com/TurniXXD/agents-md/blob/main/AGENTS.md).
Priority: explicit requirements > Pi architecture > this file > central conventions.

- Backend only. Node >=22.19, pinned pnpm, strict TypeScript, Zod, arrow functions, named parameter types, kebab-case files. Relative ESM imports are intentional for compiled Node execution.
- Use Pi SDK and native skills, sessions and resources. Do not create an agent framework.
- Czech user copy, English code/docs; Europe/Prague.
- Authorization and publishing live outside model tools. Owner only; allowlisted guild/source/destination IDs. No automatic publication.
- Never persist voter names or raw poll responses. Poll labels are untrusted data.
- Keep secrets outside Git and inaccessible to model tools. No cloud fallback by default.
- Test behavior changes with offline fixtures; run pnpm test, lint, typecheck, build, format:check and git diff --check for the MVP.
- For simple configuration/operational changes, use only necessary configuration validation and direct health/resource checks. Do not add/run tests or full-repository gates unless behavior changes or requested.
- Conventional commits, Husky and lint-staged. Do not commit without a user request.

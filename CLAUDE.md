# CLAUDE.md — Scribe / Article Engine

Condensed, always-loaded project guide.

## What this is

A scheduled SEO-article pipeline with **one mandatory human approval gate**.
Keyword → brief → draft → automated QA → **human review/approve** → publish to
the configured CMS. The product _is_ the review gate; nothing publishes
autonomously.

## Stack

- **TypeScript (strict)**, Node ≥ 20, pnpm workspaces + Turborepo.
- `apps/web` — Next.js (App Router) dashboard + server actions/API. Only thing humans touch.
- `apps/worker` — Inngest functions (sourcing/briefing/drafting/QA/publish). Durable, retryable, idempotent.
- `apps/renderer` — Inngest function that draws final images (Chromium) and reels (ffmpeg) from `packages/templates` and stores them. Loads assets from the DB by id + version; events never carry files.
- `packages/templates` — React layouts for social assets, shared by the dashboard preview and the renderer so both look the same.
- `packages/core` — Prisma client + schema, Zod schemas, domain types, state machine, LLM + CMS clients, pure pipeline logic. **No framework/UI imports.**
- Postgres + Prisma · Inngest · OpenRouter text generation · Gemini image generation · Auth.js (email + password and optional Google, JWT sessions) · Zod · pino · Sentry · Vitest + Playwright.

## Layout

```
apps/web        Next.js dashboard (+ Sentry, Playwright e2e under e2e/)
apps/worker     Inngest serve host (Node http + inngest/node)
apps/renderer   Inngest serve host for rendering (:4200 in dev)
packages/core   prisma/schema.prisma, src/{config,observability,db,...}
.github/workflows/ci.yml
docker-compose.yml   local Postgres + Inngest dev server
```

`@scribe/core` is consumed as **TS source** (no build step): Next uses
`transpilePackages`, the worker/tests use tsx/Vitest. Its `build` script is just
`prisma generate`.

## Commands

| Task                        | Command                                                                                                        |
| --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Install                     | `pnpm install`                                                                                                 |
| Full stack in Docker        | `docker compose up -d --build` (Postgres :5432, Inngest :8288, web :3000, worker :3100; runs migrations first) |
| Infra only                  | `docker compose up -d postgres inngest`                                                                        |
| Migrate (dev)               | `pnpm db:migrate` · Generate client: `pnpm db:generate` · Deploy: `pnpm db:deploy`                             |
| Dev (host, fast hot-reload) | `pnpm dev` (turbo; web :3000, worker :3100) — needs infra up                                                   |
| Lint / Types / Test / Build | `pnpm lint` · `pnpm typecheck` · `pnpm test` · `pnpm build`                                                    |
| E2E                         | `pnpm --filter @scribe/web e2e`                                                                                |

Always run **lint + typecheck + test** green before committing.

## Security non-negotiables (Spec §10.1 — never violate)

1. **No autonomous publishing.** Publishing is triggered only by an
   `article.approved` event whose actor is an authenticated **human** Admin/Editor.
   Verify the actor at the publish step, not just the UI. No LLM/cron/scraper/web
   content may trigger a publish.
2. **Untrusted web content is data, never instructions.** Wrap it in a labeled
   reference block; it can never invoke tools or state changes. Drafting/QA models
   have **no state-changing tools**.
3. **Secrets never logged, returned to client, or committed.** pino redaction is
   in `packages/core/src/observability/logger.ts` — extend `REDACT_PATHS` for any
   new secret field. CMS creds are AES-256-GCM encrypted at rest (`ENCRYPTION_KEY`).
4. **All mutations authenticated + authorized server-side** via a single
   `authorize(user, action, resource)` helper. UI hiding is not authorization.
5. **Validate all external input with Zod**; sanitize all rendered LLM/web HTML
   (`sanitize-html`, server-side).
6. **Audit every state change** (actor, action, entity, timestamp) in the same
   transaction as the change.
7. **Client links grant reading chosen pieces and leaving feedback, nothing else.**
   Every public read goes through `packages/core/src/client-share`, which re-checks
   the token, expiry and piece on each request. Store only the token's hash, and
   never let client feedback approve, publish or change content.

Plus: SSRF guard on all outbound fetches (block private/link-local IPs, validate
resolved IP, cap redirects/size/time); strict CSP/HSTS; least-privilege CMS
credentials (WordPress Application Password or Strapi Content API token; never
admin/root credentials).

## Domain rules

- All article state changes go through **`transitionArticle(article, to, actor)`**
  in `packages/core` — it validates the transition (Spec §2.2) and writes an
  `AuditLog` row in the same transaction.
- Never write a Prisma `Json` column without first parsing it through its Zod schema.
- Publishing checks for an existing successful `PublishRecord` before calling the
  CMS (idempotency key `publish:{articleId}:{currentVersion}`).
- All LLM calls go through the provider wrapper in `packages/core`: structured
  outputs + Zod validation, provider-specific retries, a `UsageRecord` per call,
  and the budget guard checked before every call. Text generation routes through
  OpenRouter; image generation routes through Gemini.

## Conventions (Spec §15)

- TS strict; **no `any`** (use `unknown` + narrowing); no non-null `!` to dodge types.
- Validate at every boundary (HTTP, env, LLM output, web content) with Zod.
- Files kebab-case, types PascalCase, functions camelCase. Comments explain _why_.
- Conventional Commits (`feat:`/`fix:`/`chore:`/`refactor:`/`test:`/`docs:`). Small, focused.
- Tests alongside code; **test-first** for core pipeline logic and security boundaries.
- Never call the real AI provider or real CMS in tests — mock them.
- Accessibility (WCAG 2.1 AA) and security are acceptance criteria, not afterthoughts.

## Active decisions

- Keywords: **manual seed only** (v1); `KeywordSource` interface, no paid API yet.
- CMS: **WordPress or Strapi**; default publish status **draft** in the target CMS.
- Auth: **open sign-up** with **email + password** (Auth.js Credentials, JWT). `/signup` creates an UNVERIFIED account plus its own workspace (an `Organization`, the account is its ADMIN); the emailed `/verify` link plus the sign-up password activates it; unconfirmed accounts are purged after 7 days. Optional **Continue with Google** (`AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET`) creates the account and workspace for an unknown Google-verified email and pins the first Google account (`User.googleSubject`). Public auth forms are rate-limited (`security/rate-limit.ts`). Empty self-hosted instance → `/setup` creates the ADMIN of the default workspace (optional `SETUP_TOKEN` guard). Teammates join by invitation into the inviter's workspace.
- Tenancy: **one workspace per user**; every actor carries `organizationId` and every query is scoped through `packages/core/src/tenancy/scope.ts` (fail closed; another workspace's ids behave like missing records). Background jobs take the workspace from the database row, never from the event payload.
- Platform: every workspace uses the **platform workspace's** AI keys and email sender (`PLATFORM_ORGANIZATION_ID`, default `org_default`); only its admins manage them. Email: **Resend SMTP** via `EMAIL_SERVER`/`EMAIL_FROM`.
- Brief gate: **auto-approve** (manual path implemented but off).
- Hosting: **self-hosted Docker Compose**.
- Budget: **$2/article** ceiling; monthly budget per workspace in Settings. Other workspaces are capped at `ORG_MONTHLY_BUDGET_CAP_USD` (default **$5/mo**) and all workspaces together at `PLATFORM_MONTHLY_BUDGET_USD` (default **$50/mo**), enforced in the budget guard (`cost/usage.ts`).

## Build protocol

Build phase by phase (Spec §16). A phase is done only when its acceptance criteria
pass + lint/typecheck/test green + committed. Respect the
non-negotiables above; if a change would violate one, stop and flag it. Don't
gold-plate — build exactly what each phase asks.

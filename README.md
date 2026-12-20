# Scribe

Scribe is a self-hosted SEO article pipeline with one mandatory human approval
gate. It turns a keyword list into briefs and drafts, runs automated QA, queues
the result for a human to review, and publishes approved articles to your CMS
as drafts. Nothing reaches your site without a person clicking approve.

- **Autopilot.** A scheduled tick picks the next keyword, drafts the article
  with OpenRouter models you choose, adds hero and inline images with Gemini,
  scores it for SEO, and parks it in review. Pacing, budgets and run windows
  are dashboard settings.
- **Social studio.** Give a topic and a brand, and Scribe writes the brief, the
  posts, carousels, stories, decks and reels, then draws the final images and
  video in the brand's colours and fonts. Every asset waits for a human; only
  approved ones can be downloaded without a watermark. Scribe does not post to
  social networks.
- **Editorial calendar.** Plan posts, videos and articles per client on a month
  or week view, drag them between days, start the writing when ready, and mark
  what has been posted.
- **Client approval links.** Send a client one private link to the pieces you
  choose. They approve or ask for changes without an account. Their answer is
  feedback for your team and never publishes or changes anything by itself.
- **Review gate.** Editors see the draft, the QA report and the SEO flags, edit
  in place, request changes, or approve. Approving is the only path to publish,
  and the publisher re-checks that a human did it.
- **Publishing.** Strapi v5 today (Markdown body, inline images uploaded to
  media, categories and tags connected by slug). WordPress is planned but not
  built.
- **Cost control.** Every model call is metered against a monthly budget and a
  per-article ceiling.
- **Self-hosted.** One Docker Compose file, Postgres, a self-hosted Inngest
  server, and a GitHub Actions workflow that redeploys on every green push.

## Quickstart (local)

Requirements: Docker, Node 20 or newer, pnpm.

```bash
cp .env.example .env
docker compose up -d --build
```

That starts Postgres, Inngest, Mailpit, the web app on http://localhost:4000
and the worker. The first visit opens `/setup`, where you create the
administrator account of your own workspace (email + password). After that,
anyone can create an account at `/signup`: each sign-up gets its own workspace,
confirms its email through a link (Mailpit catches it locally on
http://localhost:8026), and invites its own team from the Team page. With a
Google OAuth client set (`AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`), people can
also continue with Google. Then in Settings add an OpenRouter key and a Gemini
key, create a site with its Strapi token and style guide, seed some keywords,
and turn autopilot on.

Faster inner loop for development: `docker compose up -d postgres inngest mailpit`
then `pnpm install && pnpm db:migrate && pnpm dev`.
Reels need `ffmpeg` on your PATH, and final images use your installed Chrome.

## Deploy to a server

One Ubuntu VPS, Docker Compose, TLS through your existing nginx (or a bundled
Caddy), automatic redeploy from GitHub Actions on every green push to `main`.
Step by step in [docs/deploy.md](docs/deploy.md).

## Security model

The product is the approval gate, so the codebase treats these as acceptance
criteria for every change, not as goals:

1. Nothing publishes autonomously. Publishing requires an `article.approved`
   event from an authenticated human Admin or Editor, verified again at the
   publish step.
2. Fetched web content is data, never instructions, and the drafting and QA
   models have no state-changing tools.
3. Secrets are encrypted at rest (AES-256-GCM), redacted from logs, and never
   sent to the browser.
4. Every mutation is authorized server-side through one helper. Hidden buttons
   are not authorization.
5. External input is validated with Zod at every boundary.
6. Every state change is audited in the same transaction.

Details and how to report a vulnerability: [SECURITY.md](SECURITY.md).

## Configuration

Provider keys (OpenRouter, Gemini, Google Search Console), CMS credentials,
model choices, budgets and autopilot pacing are all set in the dashboard and
stored encrypted. The environment file holds infrastructure: database URL,
Inngest keys, the auth and encryption secrets, and the platform limits.

Every workspace generates with the AI keys and sends email through the sender
of the platform workspace (`PLATFORM_ORGANIZATION_ID`, the first one created
by `/setup`), and only its admins can change them. Other workspaces spend at
most `ORG_MONTHLY_BUDGET_CAP_USD` a month (default $5), and all workspaces
together at most `PLATFORM_MONTHLY_BUDGET_USD` (default $50). Sign-up needs
email delivery (`EMAIL_SERVER`/`EMAIL_FROM`, or Settings → Email in the
platform workspace). See [.env.example](.env.example).

## Status

Working end to end for Strapi sites. Known gaps:

- WordPress publisher not implemented.
- No direct posting to social networks: download approved pieces and post them.
- Reels are captions only until an ElevenLabs or OpenAI key is saved in
  Settings.
- Playwright end-to-end coverage of the review gate is pending.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CLAUDE.md](CLAUDE.md), the full
project guide. Run `pnpm lint && pnpm typecheck && pnpm test` before a pull
request.

## License

Apache License 2.0. See [LICENSE](LICENSE).

# Plurafold

**One idea. Every format.** Plurafold is a self-hosted AI content studio for articles,
social posts, carousels, stories, slide decks and reels. Your team has the final say
on every piece. Visit `/` for the public introduction when signed out or your
dashboard when signed in. The introduction is always available at `/welcome`.

Existing `@scribe` packages, environment variables and integration identifiers keep
their original names for compatibility.

- **Autopilot.** A scheduled tick picks the next keyword, drafts the article
  with OpenRouter models you choose, adds hero and inline images, scores it for
  SEO, and parks it in review. Pacing, budgets and run windows
  are dashboard settings.
- **Social studio.** Give a topic and a brand, and Plurafold writes the brief, the
  posts, carousels, stories, decks and reels, then draws the final images and
  video in the brand's colours and fonts. Every asset waits for a human; only
  approved ones can be downloaded without a watermark. Plurafold does not post to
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
- **Publishing.** WordPress (REST API with an Application Password) and Strapi
  v5. Inline images are uploaded to the media library, and existing categories
  and tags are connected by slug. New sites start by saving drafts.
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
administrator account (email + password). Invite everyone else from the Team
page: each invitation is a link you can email (once SMTP is set) or paste to
them. With a Google OAuth client set (`AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`),
people can also continue with Google, using an email that has an account or an
invitation. Then in Settings add an OpenRouter key (it covers text, images,
voice, music and video), create a site with its Strapi token and style guide,
seed some keywords, and turn autopilot on.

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

Provider keys (OpenRouter, Google Search Console), CMS credentials,
model choices, budgets and autopilot pacing are all set in the dashboard and
stored encrypted. The environment file holds only infrastructure: database
URL, Inngest keys, and the auth and encryption secrets. SMTP is optional and
can be set from Settings → Email; without it, invite and password-reset links
are copied from the Team page instead of emailed. See
[.env.example](.env.example).

## Status

Working end to end for WordPress and Strapi sites. Known gaps:

- No direct posting to social networks: download approved pieces and post them.
- Playwright end-to-end coverage of the review gate is pending.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CLAUDE.md](CLAUDE.md), the full
project guide. Run `pnpm lint && pnpm typecheck && pnpm test` before a pull
request.

## License

Apache License 2.0. See [LICENSE](LICENSE).

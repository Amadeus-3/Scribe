# Plurafold

![Plurafold campaign cover](../../apps/web/src/app/welcome/art/plurafold.jpg)

**One idea. Every format.**

Plurafold is a self-hosted AI content studio. Your team can start with a brief, develop
an article and a social campaign, and review every piece before it goes out.

## Identity

The orange fan represents several pieces opening from one brief. The homepage repeats
that movement with the campaign covers. Let the fan open once, then leave the work
still until someone interacts with it. Show the final arrangement immediately when
the visitor prefers reduced motion.

Use the [ink wordmark](plurafold-ink.png) on light backgrounds and the
[paper wordmark](plurafold-paper.png) on dark backgrounds. Both have a transparent
background. Use the [symbol](../../apps/web/src/app/icon.svg) alone at small sizes.
Leave at least half a symbol of space around the wordmark.

| Colour    | Hex       | Use                              |
| --------- | --------- | -------------------------------- |
| Paper     | `#FAF9F5` | Canvas of every page, light type |
| Ink       | `#141412` | Wordmark, text                   |
| Vermilion | `#FF5424` | Fan and drawn details            |
| Ember     | `#DA390B` | Main buttons, with white text    |
| Rust      | `#B4330B` | Links and emphasis in small text |
| Pistachio | `#D5EB96` | Human approval and signatures    |

Vermilion is too light for text and buttons on paper. Use Ember and Rust there: they
keep white and small text readable (WCAG AA).

Use Schibsted Grotesk for UI and headlines. Give the most expressive words in a
headline to Instrument Serif Italic. Keep Martian Mono for short labels and metadata.

## Pages

The studio, the sign-in pages and the client page share one light look, defined in
[`studio.css`](../../apps/web/src/app/studio.css): white panels on paper with 20 px
corners, pill buttons, and fields with 12 px corners. The public homepage has its own
style sheet.

- **One main button** per task, in Ember. Everything else is an outlined pill.
- **Pistachio** is for the editor's approval in the studio: the Approve button and the
  signature. A client's Approve button is Ember, because a client gives feedback and
  does not sign.
- **The client page never names Plurafold.** Clients see the brand the content is for.

## Voice

Name what the reader can make. Explain what happens when they approve it. Keep
the distinction between a client's feedback and the editor's decision explicit.

- **Short introduction** — Turn a single brief into articles, carousels, and reels in
  your brand’s voice. You approve every piece.
- **Review** — Your approval sends the article to your CMS as a draft.
- **Social export** — Approve this version to download it without a watermark.

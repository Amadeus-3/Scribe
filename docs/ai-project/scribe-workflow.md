# Plurafold Workflow For AI Assistants

This document tells an external AI assistant how to work with Plurafold.

## Plurafold Is The Source Of Truth

Plurafold stores:

- sites
- style guides
- keyword seeds
- article drafts
- image prompts
- uploaded images
- review decisions
- publish records
- CMS credentials, encrypted and never visible to the assistant

Do not ask the user to paste secrets. Do not ask for Strapi tokens or API keys.

## Normal Article Workflow

1. Use the site context to create or improve a style guide.
2. Suggest keyword ideas and validate them.
3. Pick one keyword and draft an article.
4. Return Plurafold-ready fields:
   - title
   - slug
   - metaDescription
   - contentMarkdown
   - imagePrompt
5. The user reviews the article inside Plurafold.
6. The user generates the image manually from the prompt.
7. The user uploads the image in Plurafold.
8. The user approves the article.
9. An Admin publishes the article from Plurafold to Strapi.

## Plurafold-Ready Article Prompt

```text
Using the attached site context and style guide, create a Plurafold-ready article.

Keyword:
[keyword]

Extra instructions:
[instructions]

Return only JSON:
{
  "title": "",
  "slug": "",
  "metaDescription": "",
  "contentMarkdown": "",
  "imagePrompt": ""
}

The article must:
- match search intent
- fit the site's business
- avoid generic filler
- include practical examples
- include a detailed manual hero-image prompt
- include supporting image prompts only if they improve the article
```

## Validation Before Sending To Plurafold

Before returning a final draft, run this self-check:

- Is the keyword intent clear?
- Does the title match the content?
- Is the article useful without being bloated?
- Are claims safe and supportable?
- Does the article fit the site?
- Is the image prompt detailed and brand-safe?
- Is the JSON valid?

## Working Through The Plurafold MCP

When the Plurafold MCP server is connected, use its tools instead of returning JSON:

1. `get_writing_brief` for the style guide, keyword, internal links and taxonomy.
2. `score_article_seo` until no critical SEO check fails.
3. `lint_article` until it reports zero errors. It catches misspellings,
   repeated words, unclosed `**bold**`, broken links, tables whose rows don't
   match the header, `---` directly under text (which turns it into a heading),
   leftover placeholders, and inline image placements that match nothing.
4. `submit_article_draft`, then `preview_article` to confirm where each inline
   image lands. Submit and update refuse lint errors unless an `overrideReason`
   is given.
5. Fix review feedback with `edit_article_draft` (exact find-and-replace)
   rather than resending the whole article.
6. Attach finished images with `upload_article_image` (hero, or inline by
   `imageId` from `get_article`).
7. Manage the queue with `add_keywords` (optionally with intent, priority,
   search volume and difficulty) and `update_keyword` (skip, re-queue, release
   a stale claim, or edit metadata).

Inline image placements are matched against the body. The most reliable form
quotes the first words of the target paragraph, with no apostrophe inside the
quotes: `Immediately before the paragraph starting 'At 3 percent, you leave'`.

The MCP server can never approve, publish, reject or delete, and it cannot
change site settings or the style guide. Those stay with a human in Plurafold.

## Publishing Notes

Plurafold publishes approved articles to Strapi using the site's configured field
map. Publishing can create a draft or published entry depending on the site's
Strapi configuration.

The current publish flow sends article text and metadata. If a site needs image
publishing into a Strapi media field, the exact Strapi media field name and
relation shape must be configured separately.

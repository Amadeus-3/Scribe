import {
  can,
  getSiteCredentialsSummary,
  getStyleGuide,
  listSitePosts,
  prisma,
  type Actor,
  type SiteDTO,
} from '@scribe/core';
import { ActionForm } from '@/components/action-form';
import { SetupSection } from '@/components/setup-section';
import { Badge, Disclosure, Field, StatusBadge, buttonClass, inputClass } from '@/components/ui';
import {
  deleteSiteAction,
  setCredentialsAction,
  setSiteStatusAction,
  suggestStyleGuideAction,
  syncSitePostsAction,
  updateSiteAction,
  upsertStyleGuideAction,
} from '@/server/actions';

const lines = (value: unknown): string =>
  Array.isArray(value) ? value.filter((v) => typeof v === 'string').join('\n') : '';

/** A saved form resets, and a select would go back to the value it first loaded
 *  with: the key makes it start again from the saved one. */
function ApprovalModeField({ cms, value }: { cms: string; value: 'DRAFT' | 'PUBLISHED' }) {
  return (
    <Field
      label="When you approve an article"
      name="publicationStatus"
      hint={`A draft still has to be published in ${cms}.`}
    >
      <select
        key={value}
        id="publicationStatus"
        name="publicationStatus"
        defaultValue={value}
        className={inputClass}
      >
        <option value="PUBLISHED">Publish it live right away</option>
        <option value="DRAFT">Save it as a draft in {cms}</option>
      </select>
    </Field>
  );
}

/** Everything that is set once per site. Finished parts stay folded. */
export async function SiteSetupTab({ actor, site }: { actor: Actor; site: SiteDTO }) {
  const canEdit = can(actor.role, 'site.update');
  const canCreds = can(actor.role, 'site.credentials.manage');
  const canGuide = can(actor.role, 'styleGuide.update');
  const [guide, sitePosts, credentialSummary] = await Promise.all([
    getStyleGuide(prisma, actor, site.id),
    listSitePosts(prisma, actor, site.id),
    canCreds ? getSiteCredentialsSummary(prisma, actor, site.id) : null,
  ]);
  const bannedText = lines(guide?.bannedPhrases);
  const pillarsText = lines(guide?.topicPillars);
  const clustersText = lines(guide?.topicClusters);
  const excludedText = lines(guide?.excludedTopics);
  // Only offered to a site that already uses it: Strapi would get plain text.
  const usesStrapiBlocks =
    credentialSummary?.cmsType === 'STRAPI' && credentialSummary.contentFormat === 'STRAPI_BLOCKS';
  const credentialStatus = site.hasCredentials ? (
    <Badge tone="ok">connected</Badge>
  ) : (
    <Badge tone="warn">needed</Badge>
  );

  if (!canEdit && !canCreds && !canGuide) {
    return <p className="text-sm text-muted">Only an admin can change how this site is set up.</p>;
  }

  return (
    <div className="grid max-w-[860px] gap-3">
      {canCreds && credentialSummary?.cmsType === 'WORDPRESS' ? (
        <SetupSection
          id="cms"
          title="CMS connection"
          description="WordPress login, and whether approving goes live or saves a draft."
          status={credentialStatus}
          needsAttention={!site.hasCredentials}
        >
          <ActionForm action={setCredentialsAction} submitLabel="Save WordPress login">
            <input type="hidden" name="id" value={site.id} />
            <input type="hidden" name="cmsType" value="WORDPRESS" />
            <p className="text-sm text-muted">
              In WordPress, sign in as an Author or Editor (not an administrator), open Profile, and
              add a password named Scribe under Application Passwords.
            </p>
            <Field
              label="WordPress username"
              name="username"
              hint="Articles appear under this user's name."
            >
              <input
                id="username"
                name="username"
                required
                defaultValue={credentialSummary.username ?? ''}
                className={inputClass}
                autoComplete="off"
              />
            </Field>
            <Field
              label="Application password"
              name="applicationPassword"
              hint={
                site.hasCredentials
                  ? 'Leave blank to keep the current one.'
                  : 'Not the password you sign in to WordPress with.'
              }
            >
              <input
                id="applicationPassword"
                name="applicationPassword"
                type="password"
                required={!site.hasCredentials}
                className={inputClass}
                autoComplete="off"
              />
            </Field>
            <Field
              label="WordPress address"
              name="apiBaseUrl"
              hint={`Only if WordPress is not at ${site.baseUrl}. Must start with https://.`}
            >
              <input
                id="apiBaseUrl"
                name="apiBaseUrl"
                type="url"
                defaultValue={credentialSummary.apiBaseUrl ?? ''}
                placeholder="https://example.com/blog"
                className={inputClass}
                autoComplete="off"
              />
            </Field>
            <ApprovalModeField cms="WordPress" value={credentialSummary.publicationStatus} />
          </ActionForm>
        </SetupSection>
      ) : null}

      {canCreds && credentialSummary?.cmsType === 'STRAPI' ? (
        <SetupSection
          id="cms"
          title="CMS connection"
          description="Strapi address and token, and whether approving goes live or saves a draft."
          status={credentialStatus}
          needsAttention={!site.hasCredentials}
        >
          <ActionForm action={setCredentialsAction} submitLabel="Save Strapi config">
            <input type="hidden" name="id" value={site.id} />
            <input type="hidden" name="cmsType" value="STRAPI" />
            <Field label="Strapi API URL" name="apiBaseUrl">
              <input
                id="apiBaseUrl"
                name="apiBaseUrl"
                type="url"
                required
                defaultValue={credentialSummary.apiBaseUrl ?? ''}
                placeholder="https://strapi.example.com"
                className={inputClass}
                autoComplete="off"
              />
            </Field>
            <Field
              label="API token"
              name="apiToken"
              hint={site.hasCredentials ? 'Leave blank to keep the current token.' : undefined}
            >
              <input
                id="apiToken"
                name="apiToken"
                type="password"
                required={!site.hasCredentials}
                className={inputClass}
                autoComplete="off"
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Collection API ID" name="collectionApiId" hint="Usually articles">
                <input
                  id="collectionApiId"
                  name="collectionApiId"
                  required
                  defaultValue={credentialSummary.collectionApiId}
                  className={inputClass}
                />
              </Field>
              <Field label="Locale" name="locale" hint="Optional">
                <input
                  id="locale"
                  name="locale"
                  defaultValue={credentialSummary.locale ?? ''}
                  className={inputClass}
                />
              </Field>
            </div>
            <Disclosure summary="Field mapping" hint="defaults fit a standard Strapi blog">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Title field" name="fieldMap.title">
                  <input
                    id="fieldMap.title"
                    name="fieldMap.title"
                    required
                    defaultValue={credentialSummary.fieldMap.title}
                    className={inputClass}
                  />
                </Field>
                <Field label="Slug field" name="fieldMap.slug">
                  <input
                    id="fieldMap.slug"
                    name="fieldMap.slug"
                    required
                    defaultValue={credentialSummary.fieldMap.slug}
                    className={inputClass}
                  />
                </Field>
                <Field label="Content field" name="fieldMap.content">
                  <input
                    id="fieldMap.content"
                    name="fieldMap.content"
                    required
                    defaultValue={credentialSummary.fieldMap.content}
                    className={inputClass}
                  />
                </Field>
                <Field
                  label="Description field"
                  name="fieldMap.metaDescription"
                  hint="Your Article content type uses description"
                >
                  <input
                    id="fieldMap.metaDescription"
                    name="fieldMap.metaDescription"
                    defaultValue={credentialSummary.fieldMap.metaDescription ?? ''}
                    className={inputClass}
                  />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Image field" name="fieldMap.image" hint="Optional media field">
                  <input
                    id="fieldMap.image"
                    name="fieldMap.image"
                    defaultValue={credentialSummary.fieldMap.image ?? ''}
                    className={inputClass}
                  />
                </Field>
                <Field label="Read time field" name="fieldMap.readTime" hint="Optional">
                  <input
                    id="fieldMap.readTime"
                    name="fieldMap.readTime"
                    defaultValue={credentialSummary.fieldMap.readTime ?? ''}
                    className={inputClass}
                  />
                </Field>
                <Field label="Author field" name="fieldMap.author" hint="Optional">
                  <input
                    id="fieldMap.author"
                    name="fieldMap.author"
                    defaultValue={credentialSummary.fieldMap.author ?? ''}
                    className={inputClass}
                  />
                </Field>
                <Field label="Date field" name="fieldMap.date" hint="Optional">
                  <input
                    id="fieldMap.date"
                    name="fieldMap.date"
                    defaultValue={credentialSummary.fieldMap.date ?? ''}
                    className={inputClass}
                  />
                </Field>
                <Field label="Featured field" name="fieldMap.featured" hint="Optional boolean">
                  <input
                    id="fieldMap.featured"
                    name="fieldMap.featured"
                    defaultValue={credentialSummary.fieldMap.featured ?? ''}
                    className={inputClass}
                  />
                </Field>
              </div>
            </Disclosure>
            {/* A saved form resets, and a select would go back to the value it first
                loaded with: the key makes it start again from the saved one. */}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Content format"
                name="contentFormat"
                hint={
                  usesStrapiBlocks
                    ? 'Strapi blocks sends plain text: headings, links and images show up as raw Markdown. Choose HTML or Markdown instead, with a text field for the content in Strapi.'
                    : undefined
                }
              >
                <select
                  key={credentialSummary.contentFormat}
                  id="contentFormat"
                  name="contentFormat"
                  defaultValue={credentialSummary.contentFormat}
                  className={inputClass}
                >
                  <option value="HTML">HTML string</option>
                  <option value="MARKDOWN">Markdown string</option>
                  {usesStrapiBlocks ? (
                    <option value="STRAPI_BLOCKS">Strapi blocks (plain text only)</option>
                  ) : null}
                </select>
              </Field>
              <ApprovalModeField cms="Strapi" value={credentialSummary.publicationStatus} />
            </div>
          </ActionForm>
        </SetupSection>
      ) : null}

      {canGuide ? (
        <SetupSection
          id="style-guide"
          title="Style guide"
          description="What the site is about and how its articles should sound."
          status={guide ? <Badge tone="ok">saved</Badge> : <Badge tone="warn">needed</Badge>}
          needsAttention={!guide}
        >
          <ActionForm action={suggestStyleGuideAction} submitLabel="Suggest with AI">
            <input type="hidden" name="siteId" value={site.id} />
            <Field label="Extra context" name="contextNotes" hint="Optional owner notes">
              <textarea
                id="contextNotes"
                name="contextNotes"
                rows={3}
                className={inputClass}
                placeholder="Business model, offers, audience, preferred article angles, visual style..."
              />
            </Field>
          </ActionForm>

          <ActionForm
            action={upsertStyleGuideAction}
            submitLabel="Save style guide"
            className="mt-4 border-t border-border pt-4"
          >
            <input type="hidden" name="siteId" value={site.id} />
            <Field label="System prompt" name="systemPrompt">
              <textarea
                id="systemPrompt"
                name="systemPrompt"
                required
                rows={5}
                defaultValue={guide?.systemPrompt ?? ''}
                className={inputClass}
              />
            </Field>
            <Field label="Business context" name="businessContext">
              <textarea
                id="businessContext"
                name="businessContext"
                rows={5}
                defaultValue={guide?.businessContext ?? ''}
                className={inputClass}
              />
            </Field>
            <Field label="Audience notes" name="audienceNotes">
              <textarea
                id="audienceNotes"
                name="audienceNotes"
                rows={4}
                defaultValue={guide?.audienceNotes ?? ''}
                className={inputClass}
              />
            </Field>
            <Field label="SEO guidance" name="seoGuidance">
              <textarea
                id="seoGuidance"
                name="seoGuidance"
                rows={4}
                defaultValue={guide?.seoGuidance ?? ''}
                className={inputClass}
              />
            </Field>
            <Disclosure summary="Voice, formatting & banned phrases" hint="optional">
              <Field label="Image prompt instructions" name="imagePromptInstructions">
                <textarea
                  id="imagePromptInstructions"
                  name="imagePromptInstructions"
                  rows={4}
                  defaultValue={guide?.imagePromptInstructions ?? ''}
                  className={inputClass}
                />
              </Field>
              <Field label="Tone notes" name="toneNotes">
                <textarea
                  id="toneNotes"
                  name="toneNotes"
                  rows={3}
                  defaultValue={guide?.toneNotes ?? ''}
                  className={inputClass}
                />
              </Field>
              <Field label="Formatting rules" name="formattingRules">
                <textarea
                  id="formattingRules"
                  name="formattingRules"
                  rows={4}
                  defaultValue={guide?.formattingRules ?? ''}
                  className={inputClass}
                />
              </Field>
              <Field
                label="Required disclaimer block"
                name="requiredDisclaimer"
                hint="Exact verbatim text required in every article (checked word-for-word by SEO QA)."
              >
                <textarea
                  id="requiredDisclaimer"
                  name="requiredDisclaimer"
                  rows={3}
                  defaultValue={guide?.requiredDisclaimer ?? ''}
                  className={inputClass}
                />
              </Field>
              <Field label="Reading level" name="readingLevel" hint="e.g. Grade 8">
                <input
                  id="readingLevel"
                  name="readingLevel"
                  defaultValue={guide?.readingLevel ?? ''}
                  className={inputClass}
                />
              </Field>
              <Field label="Banned phrases" name="bannedPhrases" hint="One per line">
                <textarea
                  id="bannedPhrases"
                  name="bannedPhrases"
                  rows={3}
                  defaultValue={bannedText}
                  className={inputClass}
                />
              </Field>
            </Disclosure>
            <Disclosure
              summary="Trending-topic discovery"
              hint="optional — targets discovery to this niche"
            >
              <Field
                label="Topic pillars"
                name="topicPillars"
                hint="Primary niche topics, one per line"
              >
                <textarea
                  id="topicPillars"
                  name="topicPillars"
                  rows={3}
                  defaultValue={pillarsText}
                  className={inputClass}
                />
              </Field>
              <Field
                label="Topic clusters"
                name="topicClusters"
                hint="Supporting subtopics, one per line"
              >
                <textarea
                  id="topicClusters"
                  name="topicClusters"
                  rows={3}
                  defaultValue={clustersText}
                  className={inputClass}
                />
              </Field>
              <Field
                label="Excluded topics"
                name="excludedTopics"
                hint="Never queue these (off-niche / brand safety), one per line"
              >
                <textarea
                  id="excludedTopics"
                  name="excludedTopics"
                  rows={2}
                  defaultValue={excludedText}
                  className={inputClass}
                />
              </Field>
              <Field label="Country (geo)" name="geo" hint="2-letter ISO code for trends, e.g. US">
                <input
                  id="geo"
                  name="geo"
                  defaultValue={guide?.geo ?? ''}
                  placeholder="US"
                  className={inputClass}
                />
              </Field>
            </Disclosure>
          </ActionForm>
        </SetupSection>
      ) : null}

      {canEdit ? (
        <SetupSection
          id="details"
          title="Site details"
          description="Name, address, CMS type, topic discovery and autopilot."
          status={<StatusBadge status={site.status} />}
        >
          <ActionForm action={updateSiteAction} submitLabel="Save details">
            <input type="hidden" name="id" value={site.id} />
            <Field label="Name" name="name">
              <input
                id="name"
                name="name"
                defaultValue={site.name}
                required
                className={inputClass}
              />
            </Field>
            <Field label="Public website URL" name="baseUrl">
              <input
                id="baseUrl"
                name="baseUrl"
                type="url"
                defaultValue={site.baseUrl}
                required
                className={inputClass}
              />
            </Field>
            <Field
              label="Post URL path prefix"
              name="articlePathPrefix"
              hint={`Where your posts live, e.g. /blog → ${site.baseUrl.replace(/\/$/, '')}${
                site.articlePathPrefix || '/blog'
              }/your-post. Leave blank if posts are at the site root. Used to build correct internal links.`}
            >
              <input
                id="articlePathPrefix"
                name="articlePathPrefix"
                defaultValue={site.articlePathPrefix ?? ''}
                placeholder="/blog"
                className={inputClass}
              />
            </Field>
            <Field
              label="Article CMS"
              name="cmsType"
              hint="Changing this removes the saved login, so you enter the new one."
            >
              <select
                key={site.cmsType}
                id="cmsType"
                name="cmsType"
                defaultValue={site.cmsType}
                className={inputClass}
              >
                <option value="STRAPI">Strapi</option>
                <option value="WORDPRESS">WordPress</option>
              </select>
            </Field>
            <Field label="Default author" name="defaultAuthor" hint="Optional, Strapi only">
              <input
                id="defaultAuthor"
                name="defaultAuthor"
                defaultValue={site.defaultAuthor ?? ''}
                className={inputClass}
              />
            </Field>
            <Disclosure
              summary="Trending-topic discovery"
              hint="optional"
              defaultOpen={Boolean(site.gscPropertyUrl) || site.discoveryEnabled}
            >
              <Field
                label="Google Search Console property"
                name="gscPropertyUrl"
                hint="e.g. sc-domain:example.com or https://example.com/"
              >
                <input
                  id="gscPropertyUrl"
                  name="gscPropertyUrl"
                  defaultValue={site.gscPropertyUrl ?? ''}
                  placeholder="sc-domain:example.com"
                  className={inputClass}
                />
              </Field>
              <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[4px] border border-border-field bg-bg px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  name="discoveryEnabled"
                  defaultChecked={site.discoveryEnabled}
                  className="size-4 accent-[#7CC8F0]"
                />
                <span>Include in the weekly auto-discovery run</span>
              </label>
              <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[4px] border border-border-field bg-bg px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  name="autopilotEnabled"
                  defaultChecked={site.autopilotEnabled}
                  className="size-4 accent-[#7CC8F0]"
                />
                <span>Let autopilot draft articles for this site</span>
              </label>
              <Field
                label="Autopilot articles per week"
                name="autopilotArticlesPerWeek"
                hint="Leave blank to use the global setting."
              >
                <input
                  id="autopilotArticlesPerWeek"
                  name="autopilotArticlesPerWeek"
                  type="number"
                  min="0"
                  defaultValue={site.autopilotArticlesPerWeek ?? ''}
                  className={inputClass}
                />
              </Field>
            </Disclosure>
          </ActionForm>
          <form action={setSiteStatusAction} className="mt-3 border-t border-border pt-3">
            <input type="hidden" name="id" value={site.id} />
            <input
              type="hidden"
              name="status"
              value={site.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE'}
            />
            <button className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              {site.status === 'ACTIVE' ? 'Pause site' : 'Activate site'}
            </button>
          </form>
        </SetupSection>
      ) : null}

      {canEdit ? (
        <SetupSection
          id="live-posts"
          title="Existing posts"
          description="Posts already on the site, used for internal links and to avoid repeats."
          status={<Badge tone="muted">{sitePosts.length} synced</Badge>}
        >
          <ActionForm action={syncSitePostsAction} submitLabel="Sync existing posts">
            <input type="hidden" name="siteId" value={site.id} />
            <Field
              label="Source"
              name="source"
              hint="Auto uses Strapi when configured, otherwise /sitemap.xml."
            >
              <select
                id="sync-posts-source"
                name="source"
                defaultValue="auto"
                className={inputClass}
              >
                <option value="auto">Auto (Strapi or sitemap)</option>
                <option value="strapi">Strapi CMS</option>
                <option value="sitemap">Public sitemap.xml</option>
              </select>
            </Field>
          </ActionForm>
          <div className="mt-3 text-xs text-muted">
            {sitePosts.length === 0 ? (
              <p>No live posts synced yet.</p>
            ) : (
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
                {sitePosts.slice(0, 10).map((post) => (
                  <li
                    key={post.id}
                    className="flex items-center justify-between gap-2 border-t border-border py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-fg">{post.title}</div>
                      <div className="truncate text-[11px] text-muted">{post.url}</div>
                    </div>
                    <Badge tone="muted">{post.source}</Badge>
                  </li>
                ))}
                {sitePosts.length > 10 ? (
                  <li className="pt-1 text-[11px] text-muted">
                    Showing 10 of {sitePosts.length} synced posts.
                  </li>
                ) : null}
              </ul>
            )}
          </div>
        </SetupSection>
      ) : null}

      {can(actor.role, 'site.delete') ? (
        <SetupSection
          id="delete"
          title="Delete site"
          description="Deletes this site with its style guide, keywords, articles and publish records."
        >
          <ActionForm action={deleteSiteAction} submitLabel="Delete site" submitVariant="danger">
            <input type="hidden" name="id" value={site.id} />
            <Field label={`Type ${site.name} to confirm`} name="confirmName">
              <input id="confirmName" name="confirmName" required className={inputClass} />
            </Field>
          </ActionForm>
        </SetupSection>
      ) : null}
    </div>
  );
}

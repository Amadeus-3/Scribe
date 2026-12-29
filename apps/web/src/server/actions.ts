'use server';

import { cookies, headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  prisma,
  createBrand,
  getBrand,
  updateBrand,
  setBrandStatus,
  parseLanguageList,
  saveBrandKit,
  setBrandLogo,
  setBrandLogoFromSuggestion,
  HexColorSchema,
  runBrandExtraction,
  applyBrandKitSuggestion,
  dismissBrandKitSuggestion,
  getOrDefaultBrandKitSnapshot,
  createAsset,
  getAsset,
  updateAssetSpec,
  approveAsset,
  requestAssetChanges,
  rejectAsset,
  createMediaStorageFromEnv,
  uploadMediaFile,
  MAX_UPLOAD_BYTES,
  MediaUploadValidationError,
  deleteMediaFile,
  findAssetUsingImage,
  requeueAsset,
  createCampaign,
  saveCampaignBrief,
  getCampaign,
  assertCampaignInScope,
  assertSiteInScope,
  campaignWhere,
  scopeFor,
  repurposeArticleIntoCampaign,
  defaultTemplateForKind,
  createSite,
  getSite,
  updateSite,
  deleteSite,
  setSiteStatus,
  setSiteCredentials,
  getSiteCredentials,
  syncSitePosts,
  addKeywords,
  authorize,
  deleteKeyword,
  requeueKeyword,
  resumeAutopilot,
  emptySuggestedFields,
  fillStyleGuide,
  getStyleGuide,
  upsertStyleGuide,
  runSiteDiscovery,
  setGscServiceAccount,
  getSettingsForActor,
  updateSetting,
  parseKeywordSeedList,
  parseBannedPhrases,
  parseTopicLines,
  issueInviteCode,
  issuePasswordResetCode,
  changeOwnPassword,
  inviteEmail,
  resolveEmailConfig,
  sendEmailWith,
  EmailConfigError,
  EmailSendError,
  McpAuthError,
  createMcpToken,
  revokeMcpToken,
  createOAuthAuthorizationCode,
  buildOAuthDenyRedirectUrl,
  setEmailConfig,
  clearEmailConfig,
  sendTestEmail,
  getEnv,
  inviteUser,
  updateUserRole,
  setUserStatus,
  deleteInvitation,
  OpenRouterError,
  PAGE_TIMEOUT_MS,
  StyleGuideSuggestionError,
  ArticleDraftError,
  CmsRequestError,
  StrapiTaxonomyError,
  assertWithinBudget,
  recordUsage,
  computeTextCostUsd,
  OpenRouterMediaError,
  collectPublicSiteContext,
  fetchOpenRouterTextModels,
  buildOpenRouterPricingCatalog,
  suggestStyleGuideWithOpenRouter,
  claimArticleRequest,
  updateArticleDraft,
  updateArticleKeyword,
  requestArticleRegeneration,
  autoAssignArticleTaxonomy,
  suggestArticleInlineImages,
  approveReviewedArticle,
  can,
  findNextArticleToReview,
  PublishModeSchema,
  requestArticleChanges,
  rejectArticle,
  publishArticleToCms,
  uploadArticleImage,
  generateArticleImage,
  uploadArticleInlineImage,
  generateArticleInlineImage,
  ArticlePublishError,
  isArticleImageMimeType,
  MAX_ARTICLE_IMAGE_BYTES,
  getOpenRouterApiKeyForArticles,
  getOpenRouterApiKeyForImages,
  getOpenRouterApiKey,
  SettingsSchema,
  fetchMediaCatalog,
  findMediaModel,
  resolveVoice,
  setOpenRouterApiKey,
  logger,
  UserFacingError,
  type AssetKind,
  type BrandStatus,
  type SettingKey,
  type UpdateArticleDraftInput,
} from '@scribe/core';
import {
  emitArticleApproved,
  emitAssetApproved,
  emitTickRequested,
  requestArticleWork,
  requestRegenerationWork,
  requestAssetWork,
  requestCampaignWork,
} from './publish-events';
import { signIn } from '@/auth';
import { forgetFailedSignIns } from '@/lib/auth-limits';
import { requireActor } from '@/lib/session';
import { BRAND_COOKIE_NAME, getActiveBrandContext } from '@/lib/brand-context';
import { absoluteUrl, appHost } from '@/lib/app-url';
import { fetchWithin } from '@/lib/fetch-within';
import { toState, str, type FormState } from './form-state';

export type { FormState };

const optStr = (v: FormDataEntryValue | null): string | undefined => {
  const s = str(v).trim();
  return s.length > 0 ? s : undefined;
};

function fileFromForm(value: FormDataEntryValue | null): File | null {
  return value &&
    typeof value === 'object' &&
    'arrayBuffer' in value &&
    typeof value.arrayBuffer === 'function'
    ? (value as File)
    : null;
}

/** The bytes of a chosen file, or null when the field was left empty. */
async function readUpload(formData: FormData): Promise<{ bytes: Buffer; filename: string } | null> {
  const file = fileFromForm(formData.get('file'));
  // Browsers send an empty, nameless file for a field nobody filled in.
  if (!file || (file.size === 0 && !file.name)) return null;
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new MediaUploadValidationError(
      `This file is too large. The size limit is ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`,
    );
  }
  return { bytes: Buffer.from(await file.arrayBuffer()), filename: file.name };
}

export async function setActiveBrandAction(brandId: string): Promise<void> {
  const actor = await requireActor();
  const store = await cookies();
  const trimmed = brandId.trim();

  if (!trimmed || trimmed === 'all') {
    store.delete(BRAND_COOKIE_NAME);
    revalidatePath('/', 'layout');
    return;
  }

  const brand = await getBrand(prisma, actor, trimmed);
  if (!brand) {
    throw new Error('Brand not found.');
  }

  store.set(BRAND_COOKIE_NAME, brand.id, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
  });
  revalidatePath('/', 'layout');
}

export async function createBrandAction(_prev: FormState, formData: FormData): Promise<FormState> {
  try {
    const actor = await requireActor();
    const slug = optStr(formData.get('slug'));
    const languages = parseLanguageList(str(formData.get('languages')));
    const timezone = optStr(formData.get('timezone')) ?? 'UTC';
    await createBrand(prisma, actor, {
      name: str(formData.get('name')),
      ...(slug ? { slug } : {}),
      primaryUrl: str(formData.get('primaryUrl')),
      languages,
      timezone,
    });
    revalidatePath('/brands');
    revalidatePath('/sites');
    revalidatePath('/');
    return { ok: true, message: 'Brand created.' };
  } catch (e) {
    return toState('brand.create', e);
  }
}

export async function updateBrandAction(
  brandId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const slug = optStr(formData.get('slug'));
    const languages = parseLanguageList(str(formData.get('languages')));
    const timezone = optStr(formData.get('timezone')) ?? 'UTC';
    await updateBrand(prisma, actor, brandId, {
      name: str(formData.get('name')),
      ...(slug ? { slug } : {}),
      primaryUrl: str(formData.get('primaryUrl')),
      languages,
      timezone,
    });
    revalidatePath('/brands');
    revalidatePath(`/brands/${brandId}`);
    revalidatePath('/');
    return { ok: true, message: 'Brand updated.' };
  } catch (e) {
    return toState('brand.update', e);
  }
}

export async function setBrandStatusAction(
  brandId: string,
  status: BrandStatus,
  _prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    await setBrandStatus(prisma, actor, brandId, status);
    revalidatePath('/brands');
    revalidatePath(`/brands/${brandId}`);
    revalidatePath('/');
    return { ok: true, message: `Brand marked ${status.toLowerCase()}.` };
  } catch (e) {
    return toState('brand.status', e);
  }
}

export async function createSiteAction(_prev: FormState, formData: FormData): Promise<FormState> {
  try {
    const actor = await requireActor();
    const brandId = optStr(formData.get('brandId'));
    await createSite(prisma, actor, {
      ...(brandId ? { brandId } : {}),
      name: str(formData.get('name')),
      baseUrl: str(formData.get('baseUrl')),
      articlePathPrefix: optStr(formData.get('articlePathPrefix')),
      cmsType: str(formData.get('cmsType')) === 'WORDPRESS' ? 'WORDPRESS' : 'STRAPI',
      defaultAuthor: optStr(formData.get('defaultAuthor')),
      gscPropertyUrl: optStr(formData.get('gscPropertyUrl')),
      discoveryEnabled: formData.get('discoveryEnabled') === 'on',
      autopilotEnabled: formData.get('autopilotEnabled') === 'on',
      autopilotArticlesPerWeek: numFromForm(formData.get('autopilotArticlesPerWeek')) ?? null,
    });
    revalidatePath('/sites');
    revalidatePath('/brands');
    revalidatePath('/');
    return { ok: true, message: 'Site created.' };
  } catch (e) {
    return toState('site.create', e);
  }
}

export async function updateSiteAction(_prev: FormState, formData: FormData): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    await updateSite(prisma, actor, id, {
      name: str(formData.get('name')),
      baseUrl: str(formData.get('baseUrl')),
      articlePathPrefix: optStr(formData.get('articlePathPrefix')),
      cmsType: str(formData.get('cmsType')) === 'STRAPI' ? 'STRAPI' : 'WORDPRESS',
      defaultAuthor: optStr(formData.get('defaultAuthor')),
      gscPropertyUrl: optStr(formData.get('gscPropertyUrl')),
      discoveryEnabled: formData.get('discoveryEnabled') === 'on',
      autopilotEnabled: formData.get('autopilotEnabled') === 'on',
      autopilotArticlesPerWeek: numFromForm(formData.get('autopilotArticlesPerWeek')) ?? null,
    });
    revalidatePath(`/sites/${id}`);
    revalidatePath('/sites');
    return { ok: true, message: 'Site updated.' };
  } catch (e) {
    return toState('site.update', e);
  }
}

export async function deleteSiteAction(_prev: FormState, formData: FormData): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    const site = await getSite(prisma, actor, id);
    if (!site) {
      return { ok: false, error: 'Site not found.' };
    }
    if (str(formData.get('confirmName')).trim() !== site.name) {
      return { ok: false, error: `Type "${site.name}" to delete this site.` };
    }
    await deleteSite(prisma, actor, id);
    revalidatePath('/sites');
  } catch (e) {
    return toState('site.delete', e);
  }

  redirect('/sites');
}

export async function setSiteStatusAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const id = str(formData.get('id'));
  const status = str(formData.get('status')) === 'PAUSED' ? 'PAUSED' : 'ACTIVE';
  await setSiteStatus(prisma, actor, id, status);
  revalidatePath('/sites');
  revalidatePath(`/sites/${id}`);
}

export async function setCredentialsAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    const cmsType = str(formData.get('cmsType'));
    const enteredStrapiToken = optStr(formData.get('apiToken'));
    const enteredWordPressPassword = optStr(formData.get('applicationPassword'));
    const existingCredentials =
      (cmsType === 'STRAPI' && !enteredStrapiToken) ||
      (cmsType !== 'STRAPI' && !enteredWordPressPassword)
        ? await getSiteCredentials(prisma, actor, id)
        : null;
    await setSiteCredentials(
      prisma,
      actor,
      id,
      cmsType === 'STRAPI'
        ? {
            cmsType: 'STRAPI',
            apiToken:
              enteredStrapiToken ??
              (existingCredentials?.cmsType === 'STRAPI' ? existingCredentials.apiToken : ''),
            apiBaseUrl: optStr(formData.get('apiBaseUrl')),
            collectionApiId: str(formData.get('collectionApiId')),
            fieldMap: {
              title: str(formData.get('fieldMap.title')),
              slug: str(formData.get('fieldMap.slug')),
              content: str(formData.get('fieldMap.content')),
              metaDescription: optStr(formData.get('fieldMap.metaDescription')),
              image: optStr(formData.get('fieldMap.image')),
              readTime: optStr(formData.get('fieldMap.readTime')),
              author: optStr(formData.get('fieldMap.author')),
              date: optStr(formData.get('fieldMap.date')),
              featured: optStr(formData.get('fieldMap.featured')),
            },
            contentFormat:
              str(formData.get('contentFormat')) === 'STRAPI_BLOCKS'
                ? 'STRAPI_BLOCKS'
                : str(formData.get('contentFormat')) === 'MARKDOWN'
                  ? 'MARKDOWN'
                  : 'HTML',
            publicationStatus:
              str(formData.get('publicationStatus')) === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT',
            locale: optStr(formData.get('locale')),
          }
        : {
            cmsType: 'WORDPRESS',
            apiBaseUrl: optStr(formData.get('apiBaseUrl')),
            username: str(formData.get('username')),
            applicationPassword:
              enteredWordPressPassword ??
              (existingCredentials?.cmsType === 'WORDPRESS'
                ? existingCredentials.applicationPassword
                : ''),
            publicationStatus:
              str(formData.get('publicationStatus')) === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT',
          },
    );
    revalidatePath(`/sites/${id}`);
    return { ok: true, message: 'Credentials saved (encrypted).' };
  } catch (e) {
    return toState('site.credentials.update', e);
  }
}

export async function addKeywordsAction(_prev: FormState, formData: FormData): Promise<FormState> {
  try {
    const actor = await requireActor();
    const siteId = str(formData.get('siteId'));
    const terms = parseKeywordSeedList(str(formData.get('terms')));
    const created = await addKeywords(prisma, actor, { siteId, terms });
    revalidatePath(`/sites/${siteId}`);
    return { ok: true, message: `Added ${created} keyword${created === 1 ? '' : 's'}.` };
  } catch (e) {
    return toState('keywords.add', e);
  }
}

export async function deleteKeywordAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const id = str(formData.get('id'));
  const siteId = str(formData.get('siteId'));
  await deleteKeyword(prisma, actor, id);
  revalidatePath(`/sites/${siteId}`);
}

/**
 * Put a keyword the autopilot gave up on back in the queue.
 *
 * Void-returning to match the sibling Remove button's plain-form usage.
 */
export async function requeueKeywordAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  authorize(actor, 'keyword.create');
  const id = str(formData.get('id'));
  const siteId = str(formData.get('siteId'));
  await requeueKeyword(prisma, actor, id);
  revalidatePath(`/sites/${siteId}`);
}

/**
 * Ask the autopilot to evaluate immediately rather than waiting for the next
 * tick. Grants no publish authority: the tick can only draft.
 */
export async function runAutopilotNowAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    authorize(actor, 'article.create');
    const siteId = str(formData.get('siteId'));
    // The tick trusts the site id it is handed, so prove it is this tenant's first.
    if (siteId) await assertSiteInScope(prisma, siteId, scopeFor(actor));
    // Asking for a run means the person thinks the last problem is solved.
    await resumeAutopilot(prisma, actor);
    await emitTickRequested({ actorId: actor.id, ...(siteId ? { siteId } : {}) });
    return { ok: true, message: 'Autopilot run requested.' };
  } catch (e) {
    return toState('autopilot.runNow', e);
  }
}

export async function discoverKeywordsAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const siteId = str(formData.get('siteId'));
    // It asks several sources and the AI, one after the other. What was found
    // before the time is up is kept.
    const result = await runSiteDiscovery(prisma, actor, siteId, {
      fetchFn: fetchWithin(PAGE_TIMEOUT_MS),
    });
    revalidatePath(`/sites/${siteId}`);
    const sourcesNote =
      Object.entries(result.bySource)
        .map(([source, n]) => `${source.replaceAll('_', ' ')}: ${n}`)
        .join(', ') || 'no sources active';
    const errorNote =
      result.errors.length > 0
        ? ` ${result.errors.length} of the sources did not answer in time or failed, so try again later for more.`
        : '';
    return {
      ok: true,
      message: `Discovered ${result.candidates} candidate${result.candidates === 1 ? '' : 's'}; queued ${result.created} new (${sourcesNote}).${errorNote}`,
    };
  } catch (e) {
    if (e instanceof OpenRouterError || e instanceof ArticleDraftError) {
      return { ok: false, error: e.message };
    }
    return toState('keywords.discover', e);
  }
}

export async function setGscServiceAccountAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    await setGscServiceAccount(prisma, actor, str(formData.get('serviceAccountJson')));
    revalidatePath('/settings');
    return { ok: true, message: 'Google Search Console key saved (encrypted).' };
  } catch (e) {
    return toState('gsc.credentials.update', e);
  }
}

export async function upsertStyleGuideAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const siteId = str(formData.get('siteId'));
    await upsertStyleGuide(prisma, actor, siteId, {
      systemPrompt: str(formData.get('systemPrompt')),
      businessContext: optStr(formData.get('businessContext')),
      audienceNotes: optStr(formData.get('audienceNotes')),
      seoGuidance: optStr(formData.get('seoGuidance')),
      imagePromptInstructions: optStr(formData.get('imagePromptInstructions')),
      toneNotes: optStr(formData.get('toneNotes')),
      formattingRules: optStr(formData.get('formattingRules')),
      requiredDisclaimer: optStr(formData.get('requiredDisclaimer')),
      readingLevel: optStr(formData.get('readingLevel')),
      bannedPhrases: parseBannedPhrases(str(formData.get('bannedPhrases'))),
      topicPillars: parseTopicLines(str(formData.get('topicPillars'))),
      topicClusters: parseTopicLines(str(formData.get('topicClusters'))),
      excludedTopics: parseTopicLines(str(formData.get('excludedTopics'))),
      geo: optStr(formData.get('geo')),
    });
    revalidatePath(`/sites/${siteId}`);
    return { ok: true, message: 'Style guide saved.' };
  } catch (e) {
    return toState('styleGuide.upsert', e);
  }
}

export async function suggestStyleGuideAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const siteId = str(formData.get('siteId'));
    const notes = optStr(formData.get('contextNotes'));
    const site = await getSite(prisma, actor, siteId);
    if (!site) {
      return { ok: false, error: 'Site not found.' };
    }

    const current = await getStyleGuide(prisma, actor, siteId);
    if (emptySuggestedFields(current).length === 0) {
      return {
        ok: true,
        message:
          'Every field already has your own text, so nothing was changed. Clear a field to get a suggestion for it.',
      };
    }

    const settings = await getSettingsForActor(prisma, actor);
    const model = settings.models.brief;
    const apiKey = await getOpenRouterApiKey(prisma, actor);
    // A slow website must leave the AI enough of the time a page request has.
    const readingMs = 30_000;
    const context = await collectPublicSiteContext({
      baseUrl: site.baseUrl,
      fetchFn: fetchWithin(readingMs),
    });

    await assertWithinBudget(prisma, { organizationId: actor.organizationId });
    const suggestion = await suggestStyleGuideWithOpenRouter({
      apiKey,
      model,
      siteName: site.name,
      siteUrl: site.baseUrl,
      siteText: context.combinedText,
      notes,
      timeoutMs: PAGE_TIMEOUT_MS - readingMs,
      onUsage: (usage) =>
        recordUsage(prisma, {
          organizationId: actor.organizationId,
          brandId: site.brandId,
          provider: 'openrouter',
          model,
          purpose: 'style_guide',
          usage,
          costUsd: computeTextCostUsd(settings.pricing, model, usage),
        }),
    });

    await fillStyleGuide(prisma, actor, siteId, suggestion);
    revalidatePath(`/sites/${siteId}`);
    return {
      ok: true,
      message: `${current ? 'AI filled in the empty fields' : 'AI wrote a style guide'} from ${context.pages.length} public page${context.pages.length === 1 ? '' : 's'}.${current ? ' Your own text was kept.' : ''}`,
    };
  } catch (e) {
    if (e instanceof StyleGuideSuggestionError) {
      logger.warn(
        { action: 'styleGuide.suggest', errorMessage: e.message },
        'AI suggestion failed',
      );
      return { ok: false, error: e.message };
    }
    return toState('styleGuide.suggest', e);
  }
}

/**
 * Hand one article to the worker. Writing takes minutes, longer than a page
 * request may last, so the page only shows that it has started.
 */
async function startArticle(
  request: { siteId: string; keywordId?: string; keyword?: string },
  instructions?: string,
): Promise<void> {
  const actor = await requireActor();
  const keyword = await claimArticleRequest(prisma, actor, request);
  try {
    await requestArticleWork(keyword, {
      organizationId: actor.organizationId,
      from: 'dashboard',
      instructions,
    });
  } finally {
    revalidatePath(`/sites/${request.siteId}`);
    // The same button sits on the campaign the article was asked for in.
    revalidatePath('/campaigns/[id]', 'page');
  }
}

export async function generateArticleDraftAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const instructions = optStr(formData.get('instructions'));
    if (instructions && instructions.length > 4000) {
      return { ok: false, error: 'Keep the instructions under 4,000 characters.' };
    }
    await startArticle(
      { siteId: str(formData.get('siteId')), keyword: str(formData.get('keyword')) },
      instructions,
    );
    return {
      ok: true,
      message: 'Writing has started. The article appears here in a few minutes.',
    };
  } catch (e) {
    return toState('article.draft', e);
  }
}

/** One-click "Generate" from a keyword row, which then shows as being written. */
export async function generateFromKeywordAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    await startArticle({
      siteId: str(formData.get('siteId')),
      keywordId: str(formData.get('keywordId')),
    });
    return { ok: true };
  } catch (e) {
    return toState('keyword.generate', e);
  }
}

/** Everything the review editor holds, as posted by Save edits and by Approve. */
function draftEditsFromForm(formData: FormData): UpdateArticleDraftInput {
  const hasTaxonomyPicker = formData.get('taxonomyPicker') === '1';
  return {
    title: str(formData.get('title')),
    slug: optStr(formData.get('slug')),
    metaDescription: optStr(formData.get('metaDescription')),
    imagePrompt: optStr(formData.get('imagePrompt')),
    contentMarkdown: str(formData.get('contentMarkdown')),
    ...(hasTaxonomyPicker
      ? {
          categorySlug: str(formData.get('categorySlug')),
          tagSlugs: formData.getAll('tagSlugs').map(String),
        }
      : {}),
  };
}

export async function updateArticleDraftAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    await updateArticleDraft(prisma, actor, id, draftEditsFromForm(formData));
    revalidatePath('/articles');
    revalidatePath(`/articles/${id}`);
    return { ok: true, message: 'Article saved.' };
  } catch (e) {
    return toState('article.update', e);
  }
}

export async function autoAssignTaxonomyAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    const article = await autoAssignArticleTaxonomy(prisma, actor, id, {
      apiKey: await getOpenRouterApiKeyForArticles(prisma, actor),
    });
    revalidatePath(`/articles/${id}`);
    return {
      ok: true,
      message:
        article.categorySlug || article.tagSlugs.length > 0
          ? 'The AI checked the category and tags.'
          : 'None of your categories or tags fit this article.',
    };
  } catch (e) {
    if (e instanceof ArticleDraftError) {
      logger.warn(
        { action: 'article.taxonomy.assign', errorMessage: e.message },
        'classify failed',
      );
      return { ok: false, error: e.message };
    }
    if (e instanceof StrapiTaxonomyError || e instanceof CmsRequestError) {
      logger.warn(
        { action: 'article.taxonomy.assign', errorMessage: e.message },
        'CMS lists unavailable',
      );
      return {
        ok: false,
        error:
          'Couldn’t load categories and tags from your CMS. Check that it is online, then try again.',
      };
    }
    return toState('article.taxonomy.assign', e);
  }
}

export async function updateArticleKeywordAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    await updateArticleKeyword(prisma, actor, id, str(formData.get('keyword')));
    revalidatePath('/articles');
    revalidatePath(`/articles/${id}`);
    return { ok: true, message: 'Keyword updated and re-scored.' };
  } catch (e) {
    return toState('article.keyword.update', e);
  }
}

export async function regenerateArticleAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    const comments = optStr(formData.get('comments'));
    if (comments && comments.length > 4000) {
      return { ok: false, error: 'Keep the comments under 4,000 characters.' };
    }
    await requestArticleRegeneration(prisma, actor, id);
    await requestRegenerationWork(actor, { articleId: id, comments });
    revalidatePath(`/articles/${id}`);
    return { ok: true, message: 'The rewrite has started. The new text appears here by itself.' };
  } catch (e) {
    return toState('article.regenerate', e);
  }
}

export async function suggestInlineImagesAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    const created = await suggestArticleInlineImages(prisma, actor, id, {
      apiKey: await getOpenRouterApiKeyForArticles(prisma, actor),
    });
    revalidatePath(`/articles/${id}`);
    return {
      ok: true,
      message:
        created.length > 0
          ? `Suggested ${created.length} in-body image${created.length === 1 ? '' : 's'}.`
          : 'No in-body images needed for this article.',
    };
  } catch (e) {
    if (e instanceof ArticleDraftError) {
      logger.warn(
        { action: 'article.inlineImages.suggest', errorMessage: e.message },
        'suggest failed',
      );
      return { ok: false, error: e.message };
    }
    return toState('article.inlineImages.suggest', e);
  }
}

/**
 * Approve what is on screen: unsaved edits are saved and signed together, then
 * the reviewer moves on to the next draft. How the send went is read back from
 * the article itself (see SendStatus), because this button is gone by then.
 */
export async function approveArticleAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  let destination: string;
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    const mayPublish = can(actor.role, 'article.publish');
    const result = await approveReviewedArticle(
      prisma,
      actor,
      id,
      {
        expectedVersion: Number(str(formData.get('expectedVersion'))),
        expectedMode: PublishModeSchema.parse(formData.get('expectedMode')),
        // Disabled fields are not posted, so a missing body means "cannot edit".
        edits: formData.has('contentMarkdown') ? draftEditsFromForm(formData) : undefined,
      },
      // The worker refuses an approval from someone who may not publish; an
      // admin sends those with the Publish button instead.
      mayPublish ? { emit: emitArticleApproved } : {},
    );
    revalidatePath('/articles');
    revalidatePath('/inbox');
    revalidatePath(`/articles/${id}`);

    if (result.publish === 'blocked_preconditions') {
      // Stay here: this page now shows what has to be fixed before it can go out.
      return { ok: true };
    }
    if (result.publish === 'emit_failed') {
      destination = `/articles/${id}?queue=failed`;
    } else {
      const { scope } = await getActiveBrandContext(actor);
      const nextId = await findNextArticleToReview(prisma, actor, id, scope);
      destination = nextId ? `/articles/${nextId}?signed=${id}` : `/inbox?signed=${id}`;
    }
  } catch (e) {
    return toState('article.approve', e);
  }
  redirect(destination);
}

export async function requestArticleChangesAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    await requestArticleChanges(prisma, actor, id, optStr(formData.get('reason')));
    revalidatePath('/articles');
    revalidatePath(`/articles/${id}`);
    return { ok: true, message: 'Changes requested.' };
  } catch (e) {
    return toState('article.requestChanges', e);
  }
}

export async function rejectArticleAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    await rejectArticle(prisma, actor, id, optStr(formData.get('reason')));
    revalidatePath('/articles');
    revalidatePath(`/articles/${id}`);
    return { ok: true, message: 'Article rejected.' };
  } catch (e) {
    return toState('article.reject', e);
  }
}

export async function publishArticleAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    await publishArticleToCms(prisma, actor, id);
    revalidatePath('/articles');
    revalidatePath(`/articles/${id}`);
    return { ok: true, message: 'Sent to the CMS.' };
  } catch (e) {
    if (e instanceof ArticlePublishError) {
      logger.warn({ action: 'article.publish', errorMessage: e.message }, 'publish failed');
      return { ok: false, error: e.message };
    }
    return toState('article.publish', e);
  }
}

export async function uploadArticleImageAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    const imageFile = fileFromForm(formData.get('imageFile'));
    if (!imageFile || imageFile.size === 0) {
      return { ok: false, error: 'Choose an image file to upload.' };
    }
    if (imageFile.size > MAX_ARTICLE_IMAGE_BYTES) {
      return { ok: false, error: 'Upload an image smaller than 5 MB.' };
    }
    if (!isArticleImageMimeType(imageFile.type)) {
      return { ok: false, error: 'Upload a JPEG, PNG, WebP, AVIF, or GIF image.' };
    }

    const dataBase64 = Buffer.from(await imageFile.arrayBuffer()).toString('base64');
    await uploadArticleImage(prisma, actor, id, {
      mimeType: imageFile.type,
      dataBase64,
    });
    revalidatePath(`/articles/${id}`);
    return { ok: true, message: 'Image uploaded.' };
  } catch (e) {
    return toState('article.image.upload', e);
  }
}

export async function generateArticleImageAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const id = str(formData.get('id'));
    await generateArticleImage(prisma, actor, id, {
      apiKey: await getOpenRouterApiKeyForImages(prisma, actor),
    });
    revalidatePath(`/articles/${id}`);
    return { ok: true, message: 'Image generated.' };
  } catch (e) {
    if (e instanceof OpenRouterMediaError) {
      logger.warn({ action: 'article.image.generate', errorMessage: e.message }, 'image failed');
      return { ok: false, error: e.message };
    }
    return toState('article.image.generate', e);
  }
}

export async function uploadArticleInlineImageAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const articleId = str(formData.get('articleId'));
    const imageId = str(formData.get('imageId'));
    const imageFile = fileFromForm(formData.get('imageFile'));
    if (!imageFile || imageFile.size === 0) {
      return { ok: false, error: 'Choose an image file to upload.' };
    }
    if (imageFile.size > MAX_ARTICLE_IMAGE_BYTES) {
      return { ok: false, error: 'Upload an image smaller than 5 MB.' };
    }
    if (!isArticleImageMimeType(imageFile.type)) {
      return { ok: false, error: 'Upload a JPEG, PNG, WebP, AVIF, or GIF image.' };
    }

    const dataBase64 = Buffer.from(await imageFile.arrayBuffer()).toString('base64');
    await uploadArticleInlineImage(prisma, actor, imageId, {
      mimeType: imageFile.type,
      dataBase64,
    });
    revalidatePath(`/articles/${articleId}`);
    return { ok: true, message: 'In-body image uploaded.' };
  } catch (e) {
    return toState('article.inlineImage.upload', e);
  }
}

export async function generateArticleInlineImageAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const articleId = str(formData.get('articleId'));
    const imageId = str(formData.get('imageId'));
    await generateArticleInlineImage(prisma, actor, imageId, {
      apiKey: await getOpenRouterApiKeyForImages(prisma, actor),
    });
    revalidatePath(`/articles/${articleId}`);
    return { ok: true, message: 'In-body image generated.' };
  } catch (e) {
    if (e instanceof OpenRouterMediaError) {
      logger.warn(
        { action: 'article.inlineImage.generate', errorMessage: e.message },
        'image failed',
      );
      return { ok: false, error: e.message };
    }
    return toState('article.inlineImage.generate', e);
  }
}

const NUMERIC_SETTINGS: SettingKey[] = [
  'monthly_budget_usd',
  'per_article_cost_ceiling_usd',
  'keyword_buffer_target',
  'autopilot_articles_per_week',
  'autopilot_min_spacing_minutes',
  'autopilot_max_unreviewed',
  'autopilot_max_concurrent_drafts',
  'autopilot_max_inline_images',
  'autopilot_budget_reserve_pct',
  'autopilot_stale_claim_minutes',
  'autopilot_keyword_buffer_low_water',
  'review_digest_hour_utc',
  'review_digest_min_articles',
];

/**
 * Booleans need their own pass and cannot join the numeric loop: an unchecked
 * HTML checkbox submits NOTHING, so absence has to be written as an explicit
 * `false` rather than skipped like a blank number field.
 */
const BOOLEAN_SETTINGS: SettingKey[] = [
  'discovery_cron_enabled',
  'autopilot_enabled',
  'autopilot_generate_hero_image',
  'autopilot_generate_inline_images',
  'autopilot_assign_taxonomy',
  'review_digest_enabled',
];

/**
 * Parse a numeric form field, or undefined when it is blank or unparseable.
 * `Number('abc')` is NaN, which Zod rejects with a raw ZodError that would
 * surface at the user and fail the whole save over one stray character.
 */
function numFromForm(value: FormDataEntryValue | null): number | undefined {
  const raw = str(value);
  if (raw === '') return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Split a comma/newline separated email list, dropping blanks. */
function parseEmailList(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export async function updateSettingsAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    for (const key of NUMERIC_SETTINGS) {
      const value = numFromForm(formData.get(key));
      if (value === undefined) continue;
      await updateSetting(prisma, actor, key, value);
    }
    for (const key of BOOLEAN_SETTINGS) {
      await updateSetting(prisma, actor, key, formData.get(key) === 'on');
    }
    // Nested objects and arrays need bespoke assembly.
    const startHour = numFromForm(formData.get('autopilot_run_window.startHour'));
    const endHour = numFromForm(formData.get('autopilot_run_window.endHour'));
    const tzOffset = numFromForm(formData.get('autopilot_run_window.timezoneOffsetMinutes'));
    if (startHour !== undefined || endHour !== undefined || tzOffset !== undefined) {
      const days = formData
        .getAll('autopilot_run_window.daysOfWeek')
        .map((entry) => Number(str(entry)))
        .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
      await updateSetting(prisma, actor, 'autopilot_run_window', {
        daysOfWeek: days,
        startHour: startHour ?? 0,
        endHour: endHour ?? 24,
        timezoneOffsetMinutes: tzOffset ?? 0,
      });
    }

    const recipientsRaw = formData.get('review_digest_recipients');
    if (recipientsRaw !== null) {
      // Zod's .email() rejects malformed entries, surfaced via toState.
      await updateSetting(
        prisma,
        actor,
        'review_digest_recipients',
        parseEmailList(str(recipientsRaw)),
      );
    }

    revalidatePath('/settings');
    return { ok: true, message: 'Settings saved.' };
  } catch (e) {
    return toState('settings.update', e);
  }
}

export async function setOpenRouterApiKeyAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    await setOpenRouterApiKey(prisma, actor, str(formData.get('openrouterApiKey')));
    revalidatePath('/settings');
    return { ok: true, message: 'OpenRouter API key saved encrypted.' };
  } catch (e) {
    return toState('openrouter.apiKey.update', e);
  }
}

export async function saveModelSettingsAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const current = await getSettingsForActor(prisma, actor);
    const media = SettingsSchema.shape.media_models.parse({
      image: {
        model: str(formData.get('image.model')),
        quality: str(formData.get('image.quality')),
      },
      voice: {
        enabled: formData.get('voice.enabled') === 'on',
        model: str(formData.get('voice.model')),
        voice: optStr(formData.get('voice.voice')) ?? 'default',
      },
      music: {
        enabled: formData.get('music.enabled') === 'on',
        model: str(formData.get('music.model')),
      },
      video: {
        clipsPerReel: numFromForm(formData.get('video.clipsPerReel')),
        model: str(formData.get('video.model')),
      },
    });
    for (const kind of ['voice', 'music', 'video'] as const) {
      if (!findMediaModel(current.media_catalog, kind, media[kind].model)) {
        return { ok: false, error: `Sync the catalog to use ${media[kind].model}.` };
      }
    }
    // Voices belong to one model, and a wrong one would make every reel fail.
    const voiceModel = findMediaModel(current.media_catalog, 'voice', media.voice.model);
    const voice = resolveVoice(voiceModel ?? { voices: [] }, media.voice.voice);
    const previous = current.media_models.voice;
    if (voice !== null) {
      media.voice.voice = voice;
    } else if (media.voice.model !== previous.model && media.voice.voice === previous.voice) {
      // The voice was left over from the old model, not chosen for this one.
      media.voice.voice = 'default';
    } else {
      return {
        ok: false,
        error: `${media.voice.model} has no voice called “${media.voice.voice}”. Pick one from the list, or leave it empty.`,
      };
    }

    await updateSetting(prisma, actor, 'models', {
      ideas: str(formData.get('models.ideas')),
      brief: str(formData.get('models.brief')),
      draft: str(formData.get('models.draft')),
      qa: str(formData.get('models.qa')),
    });
    await updateSetting(prisma, actor, 'media_models', media);
    const assetLimit = numFromForm(formData.get('per_asset_cost_ceiling_usd'));
    if (assetLimit !== undefined) {
      await updateSetting(prisma, actor, 'per_asset_cost_ceiling_usd', assetLimit);
    }
    revalidatePath('/settings');
    return { ok: true, message: 'Models saved.' };
  } catch (e) {
    return toState('models.update', e);
  }
}

export async function syncOpenRouterModelsAction(
  _prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const settings = await getSettingsForActor(prisma, actor);
    const apiKey = await getOpenRouterApiKey(prisma, actor);
    if (!apiKey) {
      return { ok: false, error: 'Save an OpenRouter API key first.' };
    }
    const [models, mediaCatalog] = await Promise.all([
      fetchOpenRouterTextModels({ apiKey }),
      fetchMediaCatalog({ apiKey }),
    ]);
    const pricing = {
      ...settings.pricing,
      ...buildOpenRouterPricingCatalog(models),
    };

    await updateSetting(prisma, actor, 'openrouter', {
      modelCatalogSyncedAt: new Date().toISOString(),
      modelCatalog: models,
    });
    await updateSetting(prisma, actor, 'pricing', pricing);
    await updateSetting(prisma, actor, 'media_catalog', mediaCatalog);

    revalidatePath('/settings');
    const { image, voice, music, video } = mediaCatalog;
    return {
      ok: true,
      message: `Synced ${models.length} text, ${image.length} picture, ${voice.length} voice, ${music.length} music and ${video.length} video models.`,
    };
  } catch (e) {
    if (e instanceof OpenRouterError || e instanceof OpenRouterMediaError) {
      return { ok: false, error: e.message };
    }
    return toState('openrouter.models.sync', e);
  }
}

// ── Team (Spec §10.2: invitation-only access) ─────────────────────────────────

function hoursLeft(expiresAt: Date): string {
  const h = Math.max(1, Math.round((expiresAt.getTime() - Date.now()) / 3_600_000));
  return h >= 48 ? `${Math.round(h / 24)} days` : `${h} hour${h === 1 ? '' : 's'}`;
}

/** Create the invitation; email the join link when SMTP exists, always show it. */
export async function inviteUserAction(_prev: FormState, formData: FormData): Promise<FormState> {
  let invited: Awaited<ReturnType<typeof inviteUser>>;
  let organizationId: string;
  try {
    const actor = await requireActor();
    organizationId = actor.organizationId;
    invited = await inviteUser(prisma, actor, {
      email: str(formData.get('email')),
      role: str(formData.get('role')),
    });
    revalidatePath('/team');
  } catch (e) {
    return toState('user.invite', e);
  }
  const joinUrl = absoluteUrl(`/join?code=${invited.code}`);
  const validity = hoursLeft(invited.expiresAt);
  // Delivery is best-effort: the row and the code exist either way. The
  // inviting organisation's own mail settings send it.
  const resolved = await resolveEmailConfig(prisma, organizationId);
  if (resolved) {
    try {
      await sendEmailWith(resolved.config, {
        to: [invited.email],
        ...inviteEmail({ joinUrl, host: appHost(), role: invited.role }),
      });
      return {
        ok: true,
        message: `Invitation emailed to ${invited.email} (valid ${validity}). You can also hand them this link:`,
        detail: joinUrl,
      };
    } catch (e) {
      logger.warn(
        { errorType: e instanceof Error ? e.name : typeof e },
        'invitation created but the email could not be sent',
      );
    }
  }
  return {
    ok: true,
    message: `Invitation created. Send ${invited.email} this link (valid ${validity}, works once):`,
    detail: joinUrl,
  };
}

export async function reissueInviteCodeAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const issued = await issueInviteCode(prisma, actor, str(formData.get('userId')));
    return {
      ok: true,
      message: `New invite link for ${issued.email} (valid ${hoursLeft(issued.expiresAt)}); the old one no longer works:`,
      detail: absoluteUrl(`/join?code=${issued.code}`),
    };
  } catch (e) {
    return toState('user.invite.reissue', e);
  }
}

export async function issuePasswordResetAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const issued = await issuePasswordResetCode(prisma, actor, str(formData.get('userId')));
    return {
      ok: true,
      message: `Reset link for ${issued.email} (valid ${hoursLeft(issued.expiresAt)}, works once):`,
      detail: absoluteUrl(`/reset?code=${issued.code}`),
    };
  } catch (e) {
    return toState('user.passwordReset.issue', e);
  }
}

export async function changePasswordAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (str(formData.get('newPassword')) !== str(formData.get('confirmPassword'))) {
    return { ok: false, error: 'The two new passwords do not match.' };
  }
  try {
    const actor = await requireActor();
    const newPassword = str(formData.get('newPassword'));
    const { email } = await changeOwnPassword(prisma, actor, {
      currentPassword: str(formData.get('currentPassword')),
      newPassword,
    });
    return await staySignedIn(email, newPassword);
  } catch (e) {
    return toState('user.password.change', e);
  }
}

/** A new password ends every session, so give this device a new one. */
async function staySignedIn(email: string, password: string): Promise<FormState> {
  try {
    forgetFailedSignIns(await headers(), email);
    await signIn('credentials', { email, password, redirect: false });
  } catch (e) {
    // The password is saved either way; an error here would suggest it is not.
    logger.warn(
      { errorType: e instanceof Error ? e.name : typeof e },
      'could not renew the session after a password change',
    );
    return { ok: true, message: 'Password changed. Sign in again with the new one.' };
  }
  return {
    ok: true,
    message: 'Password changed. Your other devices are signed out within 5 minutes.',
  };
}

export async function updateUserRoleAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const role = str(formData.get('role'));
    if (role !== 'ADMIN' && role !== 'EDITOR' && role !== 'VIEWER') {
      return { ok: false, error: 'Unknown role.' };
    }
    await updateUserRole(prisma, actor, str(formData.get('userId')), role);
    revalidatePath('/team');
    return { ok: true, message: 'Role saved.' };
  } catch (e) {
    return toState('user.role.update', e);
  }
}

export async function setUserStatusAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const status = str(formData.get('status'));
    if (status !== 'ACTIVE' && status !== 'DISABLED') {
      return { ok: false, error: 'Unknown status.' };
    }
    await setUserStatus(prisma, actor, str(formData.get('userId')), status);
    revalidatePath('/team');
    return { ok: true, message: status === 'DISABLED' ? 'Account disabled.' : 'Account enabled.' };
  } catch (e) {
    return toState('user.status.update', e);
  }
}

export async function deleteInvitationAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    await deleteInvitation(prisma, actor, str(formData.get('userId')));
    revalidatePath('/team');
    return { ok: true, message: 'Invitation deleted.' };
  } catch (e) {
    return toState('user.invitation.delete', e);
  }
}

// ── Email delivery (Settings > Email) ────────────────────────────────────────

export async function setEmailConfigAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    await setEmailConfig(prisma, actor, {
      serverUrl: str(formData.get('serverUrl')),
      from: str(formData.get('from')),
    });
    revalidatePath('/settings');
    return { ok: true, message: 'Email settings saved encrypted. Send a test email to confirm.' };
  } catch (e) {
    return toState('email.config.update', e);
  }
}

export async function clearEmailConfigAction(
  _prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    await clearEmailConfig(prisma, actor);
    revalidatePath('/settings');
    return {
      ok: true,
      message: 'Stored email settings removed; the environment fallback applies.',
    };
  } catch (e) {
    return toState('email.config.clear', e);
  }
}

export async function sendTestEmailAction(
  _prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const result = await sendTestEmail(prisma, actor, getEnv().APP_BASE_URL);
    return {
      ok: true,
      message: `Test email sent to ${result.to} using the ${result.source} config.`,
    };
  } catch (e) {
    if (e instanceof Error && !(e instanceof EmailConfigError) && !(e instanceof EmailSendError)) {
      // nodemailer connection/auth failures: surface the class of problem, not the URL.
      logger.warn({ action: 'email.test', errorType: e.name }, 'test email failed');
      return {
        ok: false,
        error: `Could not send: ${(e.message.split('\n')[0] ?? e.name).slice(0, 160)}`,
      };
    }
    return toState('email.test', e);
  }
}

// ── MCP connections & OAuth 2.1 consent ──────────────────────────────────────

export async function createMcpTokenAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const { token, record } = await createMcpToken(prisma, actor, {
      name: str(formData.get('name')),
    });
    revalidatePath('/settings');
    return {
      ok: true,
      message: `Created "${record.name}". Copy this token now — it will not be shown again.`,
      detail: token,
    };
  } catch (e) {
    return toState('mcp.token.create', e);
  }
}

export async function revokeMcpTokenAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    await revokeMcpToken(prisma, actor, str(formData.get('tokenId')));
    revalidatePath('/settings');
    return { ok: true, message: 'Token revoked.' };
  } catch (e) {
    return toState('mcp.token.revoke', e);
  }
}

export async function syncSitePostsAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const siteId = str(formData.get('siteId'));
  const rawSource = str(formData.get('source'));
  const source = rawSource === 'strapi' || rawSource === 'sitemap' ? rawSource : ('auto' as const);
  try {
    const actor = await requireActor();
    const result = await syncSitePosts(prisma, actor, siteId, { source });
    revalidatePath(`/sites/${siteId}`);
    return {
      ok: true,
      message: `Synced ${result.syncedCount} post(s) from ${result.source}.`,
    };
  } catch (e) {
    return toState('site.posts.sync', e);
  }
}

export interface OAuthConsentState {
  ok: boolean;
  error?: string;
  redirectUrl?: string;
}

function readOAuthParamsFromForm(formData: FormData) {
  const state = str(formData.get('state'));
  const scope = str(formData.get('scope'));
  return {
    response_type: str(formData.get('response_type')),
    client_id: str(formData.get('client_id')),
    redirect_uri: str(formData.get('redirect_uri')),
    code_challenge: str(formData.get('code_challenge')),
    code_challenge_method: str(formData.get('code_challenge_method')),
    ...(state ? { state } : {}),
    ...(scope ? { scope } : {}),
  };
}

export async function approveOAuthAction(
  _prev: OAuthConsentState,
  formData: FormData,
): Promise<OAuthConsentState> {
  try {
    const actor = await requireActor();
    const { redirectUrl } = await createOAuthAuthorizationCode(
      prisma,
      actor,
      readOAuthParamsFromForm(formData),
    );
    return { ok: true, redirectUrl };
  } catch (e) {
    if (e instanceof McpAuthError) {
      return { ok: false, error: e.message };
    }
    return { ok: false, error: toState('mcp.oauth.approve', e).error ?? 'Authorization failed.' };
  }
}

export async function denyOAuthAction(
  _prev: OAuthConsentState,
  formData: FormData,
): Promise<OAuthConsentState> {
  try {
    await requireActor();
    const redirectUrl = await buildOAuthDenyRedirectUrl(prisma, readOAuthParamsFromForm(formData));
    return { ok: true, redirectUrl };
  } catch (e) {
    if (e instanceof McpAuthError) {
      return { ok: false, error: e.message };
    }
    return { ok: false, error: toState('mcp.oauth.deny', e).error ?? 'Request failed.' };
  }
}

function splitCsvLines(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseProofPointLines(raw: string): Array<{ claim: string; sourceUrl: string }> {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const sep = line.indexOf('|');
      if (sep <= 0) {
        return { claim: line, sourceUrl: 'user_provided' };
      }
      const claim = line.slice(0, sep).trim();
      const maybeUrl = line.slice(sep + 1).trim();
      return {
        claim,
        sourceUrl:
          maybeUrl.startsWith('http://') || maybeUrl.startsWith('https://')
            ? maybeUrl
            : 'user_provided',
      };
    });
}

async function resolveOptionalOpenRouterKey(
  actor: Awaited<ReturnType<typeof requireActor>>,
): Promise<string | undefined> {
  try {
    const key = await getOpenRouterApiKey(prisma, actor);
    return key ?? process.env.OPENROUTER_API_KEY ?? undefined;
  } catch {
    return process.env.OPENROUTER_API_KEY ?? undefined;
  }
}

export async function saveBrandKitAction(
  brandId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const prevSnapshot = await getOrDefaultBrandKitSnapshot(prisma, actor, brandId);
    const paletteColors = splitCsvLines(str(formData.get('paletteColors'))).slice(0, 6);
    const radiusRaw = Number(
      str(formData.get('cornerRadiusPx')) || prevSnapshot.visualStyle.cornerRadiusPx,
    );
    const emojiRaw = str(formData.get('emojiPolicy'));
    const emojiPolicy =
      emojiRaw === 'none' || emojiRaw === 'sparing' || emojiRaw === 'expressive'
        ? emojiRaw
        : prevSnapshot.voice.emojiPolicy;
    const imageryRaw = str(formData.get('imageryStyle'));
    const imageryStyle =
      imageryRaw === 'photo' ||
      imageryRaw === 'illustration' ||
      imageryRaw === '3d' ||
      imageryRaw === 'flat' ||
      imageryRaw === 'abstract'
        ? imageryRaw
        : prevSnapshot.visualStyle.imageryStyle;
    const motionRaw = str(formData.get('motionIntensity'));
    const motionIntensity =
      motionRaw === 'calm' || motionRaw === 'balanced' || motionRaw === 'energetic'
        ? motionRaw
        : prevSnapshot.visualStyle.motionIntensity;

    const saved = await saveBrandKit(prisma, actor, brandId, {
      paletteColors: paletteColors.length > 0 ? paletteColors : prevSnapshot.palette.inputs,
      typography: {
        ...prevSnapshot.typography,
        heading: {
          ...prevSnapshot.typography.heading,
          family: optStr(formData.get('headingFont')) ?? prevSnapshot.typography.heading.family,
        },
        body: {
          ...prevSnapshot.typography.body,
          family: optStr(formData.get('bodyFont')) ?? prevSnapshot.typography.body.family,
        },
      },
      voice: {
        ...prevSnapshot.voice,
        tone: optStr(formData.get('tone')) ?? prevSnapshot.voice.tone,
        audience: optStr(formData.get('audience')) ?? prevSnapshot.voice.audience,
        readingLevel: optStr(formData.get('readingLevel')) ?? prevSnapshot.voice.readingLevel,
        emojiPolicy,
        defaultCta: optStr(formData.get('defaultCta')) ?? prevSnapshot.voice.defaultCta,
        bannedPhrases: splitCsvLines(str(formData.get('bannedPhrases'))),
        hashtagSets: splitCsvLines(str(formData.get('hashtagSets'))),
        requiredDisclaimer: optStr(formData.get('requiredDisclaimer')) ?? null,
      },
      context: {
        ...prevSnapshot.context,
        summary: str(formData.get('contextSummary')).trim(),
        differentiators: str(formData.get('differentiators'))
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        restrictedClaims: str(formData.get('restrictedClaims'))
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        proofPoints: parseProofPointLines(str(formData.get('proofPoints'))),
        terminology: {
          preferred: splitCsvLines(str(formData.get('terminologyPreferred'))),
          productNames: splitCsvLines(str(formData.get('productNames'))),
          avoid: splitCsvLines(str(formData.get('terminologyAvoid'))),
        },
      },
      visualStyle: {
        ...prevSnapshot.visualStyle,
        imageryStyle,
        promptSuffix:
          str(formData.get('promptSuffix')).trim() || prevSnapshot.visualStyle.promptSuffix,
        cornerRadiusPx: Number.isFinite(radiusRaw)
          ? Math.max(0, Math.min(48, Math.round(radiusRaw)))
          : prevSnapshot.visualStyle.cornerRadiusPx,
        motionIntensity,
      },
      handles: {
        instagram: optStr(formData.get('handleInstagram')),
        linkedin: optStr(formData.get('handleLinkedin')),
        tiktok: optStr(formData.get('handleTiktok')),
        youtube: optStr(formData.get('handleYoutube')),
        x: optStr(formData.get('handleX')),
        linkInBioPolicy:
          optStr(formData.get('linkInBioPolicy')) ?? prevSnapshot.handles.linkInBioPolicy,
      },
    });
    revalidatePath(`/brands/${brandId}/kit`);
    revalidatePath(`/brands/${brandId}`);
    return { ok: true, message: `Saved as version ${saved.version}.` };
  } catch (e) {
    return toState('brandKit.update', e);
  }
}

export async function setBrandLogoAction(
  brandId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const mediaFileId = optStr(formData.get('mediaFileId'));
    const source = (await readUpload(formData)) ?? (mediaFileId ? { mediaFileId } : null);
    if (!source) {
      return { ok: false, error: 'Choose a file, or pick a picture from the library.' };
    }
    const storage = createMediaStorageFromEnv();
    await setBrandLogo(prisma, storage, actor, brandId, source, scopeFor(actor, brandId));
    revalidatePath(`/brands/${brandId}/kit`);
    revalidatePath('/media');
    return { ok: true, message: 'Logo saved.' };
  } catch (e) {
    return toState('brandKit.logo', e);
  }
}

export async function removeBrandLogoAction(
  brandId: string,
  _prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const storage = createMediaStorageFromEnv();
    await setBrandLogo(prisma, storage, actor, brandId, null, scopeFor(actor, brandId));
    revalidatePath(`/brands/${brandId}/kit`);
    return { ok: true, message: 'Logo removed.' };
  } catch (e) {
    return toState('brandKit.logo', e);
  }
}

export async function extractBrandFromSiteAction(
  brandId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const brand = await getBrand(prisma, actor, brandId);
    if (!brand) {
      return { ok: false, error: 'Brand not found.' };
    }
    const baseUrl = optStr(formData.get('url')) ?? brand.primaryUrl;
    const openRouterApiKey = await resolveOptionalOpenRouterKey(actor);
    const suggestion = await runBrandExtraction(prisma, actor, brandId, {
      baseUrl,
      openRouterApiKey,
      scope: scopeFor(actor, brandId),
    });
    revalidatePath(`/brands/${brandId}/kit`);
    return {
      ok: true,
      message:
        suggestion.payload.warnings.length > 0
          ? 'Done, but something is missing. See the notes below.'
          : 'Done. Check what we found below before you use it.',
    };
  } catch (e) {
    return toState('brandKit.extract', e);
  }
}

export async function applyBrandKitSuggestionAction(
  brandId: string,
  suggestionId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const useExtractedColors = str(formData.get('useExtractedColors')) === 'on';
    const logoUrl = optStr(formData.get('logoUrl'));
    // First, because it can fail: the suggestion then stays, to try again without this logo.
    if (logoUrl) {
      await setBrandLogoFromSuggestion(
        prisma,
        createMediaStorageFromEnv(),
        actor,
        suggestionId,
        logoUrl,
      );
    }
    const saved = await applyBrandKitSuggestion(prisma, actor, suggestionId, {
      useExtractedColors,
    });
    revalidatePath(`/brands/${brandId}/kit`);
    return { ok: true, message: `Added to the brand kit (version ${saved.version}).` };
  } catch (e) {
    return toState('brandKit.suggestionApply', e);
  }
}

export async function dismissBrandKitSuggestionAction(
  brandId: string,
  suggestionId: string,
  _prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    await dismissBrandKitSuggestion(prisma, actor, suggestionId);
    revalidatePath(`/brands/${brandId}/kit`);
    return { ok: true, message: 'Suggestion dismissed.' };
  } catch (e) {
    return toState('brandKit.suggestionDismiss', e);
  }
}

export async function onboardBrandAction(_prev: FormState, formData: FormData): Promise<FormState> {
  let brandId: string;
  try {
    const actor = await requireActor();
    // Checked first: a typo in a color must not leave a half-made brand behind.
    const paletteColors = HexColorSchema.array().parse(
      splitCsvLines(str(formData.get('paletteColors'))).slice(0, 6),
    );
    const brand = await createBrand(prisma, actor, {
      name: str(formData.get('name')),
      primaryUrl: str(formData.get('primaryUrl')),
      languages: parseLanguageList(str(formData.get('languages')) || 'en'),
      timezone: optStr(formData.get('timezone')) ?? 'UTC',
    });

    await saveBrandKit(prisma, actor, brand.id, {
      paletteColors: paletteColors.length > 0 ? paletteColors : ['#2563eb', '#0f172a', '#f59e0b'],
      typography: {
        heading: {
          family: optStr(formData.get('headingFont')) ?? 'Inter',
          weights: [600, 700],
          source: 'google',
        },
        body: {
          family: optStr(formData.get('bodyFont')) ?? 'Inter',
          weights: [400, 500],
          source: 'google',
        },
      },
      voice: {
        tone: optStr(formData.get('tone')) ?? 'Clear, authoritative, practical',
        audience: optStr(formData.get('audience')) ?? 'Decision-makers',
      },
      context: {
        summary: str(formData.get('contextSummary')).trim(),
      },
      handles: {
        instagram: optStr(formData.get('handleInstagram')),
        linkedin: optStr(formData.get('handleLinkedin')),
      },
    });

    if (str(formData.get('runExtraction')) === 'on') {
      try {
        const openRouterApiKey = await resolveOptionalOpenRouterKey(actor);
        await runBrandExtraction(prisma, actor, brand.id, {
          baseUrl: brand.primaryUrl,
          openRouterApiKey,
          scope: scopeFor(actor, brand.id),
        });
      } catch (extractErr) {
        logger.warn(
          { err: extractErr, brandId: brand.id },
          'Best-effort onboarding extraction failed',
        );
      }
    }

    const store = await cookies();
    store.set(BRAND_COOKIE_NAME, brand.id, {
      path: '/',
      httpOnly: false,
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 365,
    });
    revalidatePath('/brands');
    brandId = brand.id;
  } catch (e) {
    return toState('brand.onboard', e);
  }
  // redirect() works by throwing, so it cannot be inside the try above.
  redirect(`/brands/${brandId}/kit`);
}

export async function uploadMediaAssetFileAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const { activeBrandId } = await getActiveBrandContext(actor);
    const brandId = optStr(formData.get('brandId')) ?? activeBrandId;
    if (!brandId) {
      return { ok: false, error: 'Choose a brand first.' };
    }
    const upload = await readUpload(formData);
    if (!upload) {
      return { ok: false, error: 'Choose a file to upload.' };
    }
    const storage = createMediaStorageFromEnv();
    await uploadMediaFile(
      prisma,
      storage,
      actor,
      {
        brandId,
        bytes: upload.bytes,
        source: 'UPLOAD',
        description: optStr(formData.get('description')) ?? upload.filename,
        tags: splitCsvLines(str(formData.get('tags'))),
        provenance: {
          filename: upload.filename,
          uploadedById: actor.id,
        },
      },
      // The form names the brand, which need not be the one picked in the menu.
      scopeFor(actor, brandId),
    );
    revalidatePath('/media');
    return { ok: true, message: `Uploaded "${upload.filename}".` };
  } catch (e) {
    return toState('media.upload', e);
  }
}

export async function deleteMediaAssetFileAction(
  mediaFileId: string,
  _prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const scope = scopeFor(actor);
    const storage = createMediaStorageFromEnv();
    await deleteMediaFile(
      prisma,
      storage,
      actor,
      mediaFileId,
      {
        // Deliberately not narrowed to the organisation: deleteMediaFile only
        // calls this after proving the file is in the actor's scope, and any
        // rendered output still pointing at the file must block the delete.
        checkExtraReferences: async (fid) => {
          const user = await findAssetUsingImage(prisma, actor, fid);
          if (user) {
            throw new UserFacingError(
              `“${user.title}” uses this picture, so it cannot be deleted. Archive that piece first.`,
            );
          }
          return (await prisma.assetOutput.count({ where: { mediaFileId: fid } })) > 0;
        },
      },
      scope,
    );
    revalidatePath('/media');
    return { ok: true, message: 'File deleted.' };
  } catch (e) {
    return toState('media.delete', e);
  }
}

export async function createQuickAssetAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const { scope } = await getActiveBrandContext(actor);
    const brandId = optStr(formData.get('brandId')) ?? scope.brandId;
    if (!brandId) {
      return { ok: false, error: 'Create or select a brand first.' };
    }
    const kind = str(formData.get('kind')) as AssetKind;
    const brand = await getBrand(prisma, actor, brandId);
    if (!brand) return { ok: false, error: 'Brand not found.' };
    const asset = await createAsset(
      prisma,
      actor,
      {
        ...defaultTemplateForKind(kind),
        brandId,
        kind,
        title: str(formData.get('title')),
        language: optStr(formData.get('language')) ?? 'en',
        autoGenerated: false,
      },
      scope,
    );
    await requestAssetWork({
      organizationId: brand.organizationId,
      brandId,
      assetId: asset.id,
      mode: 'generate',
    });
    revalidatePath('/assets');
    revalidatePath('/inbox');
    return {
      ok: true,
      message: `Writing "${asset.title}" for ${brand.name}. It will appear in your inbox when it is ready.`,
    };
  } catch (e) {
    return toState('asset.create', e);
  }
}

export async function updateAssetSpecAction(
  assetId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const scope = scopeFor(actor);
    const specJson = JSON.parse(str(formData.get('specJson')));
    const copyJson = JSON.parse(str(formData.get('copyJson')) || '{}');
    const updated = await updateAssetSpec(
      prisma,
      actor,
      assetId,
      {
        title: optStr(formData.get('title')),
        templateId: optStr(formData.get('templateId')),
        spec: specJson,
        copy: copyJson,
        note: optStr(formData.get('note')) ?? 'Studio edit',
      },
      scope,
    );
    const brand = await getBrand(prisma, actor, updated.brandId);
    if (!brand) return { ok: false, error: 'Brand not found.' };
    await requestAssetWork({
      organizationId: brand.organizationId,
      brandId: updated.brandId,
      assetId,
      mode: 'render',
    });
    revalidatePath(`/assets/${assetId}`);
    revalidatePath('/assets');
    revalidatePath('/inbox');
    return { ok: true, message: `Saved v${updated.currentVersion}. Drawing the new files now.` };
  } catch (e) {
    return toState('asset.edit', e);
  }
}

/** Send a stuck, failed or returned asset through the pipeline again. */
export async function restartAssetAction(
  assetId: string,
  _prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const scope = scopeFor(actor);
    const { asset, organizationId, mode } = await requeueAsset(prisma, actor, assetId, scope);
    await requestAssetWork({ organizationId, brandId: asset.brandId, assetId, mode });
    revalidatePath(`/assets/${assetId}`);
    revalidatePath('/assets');
    revalidatePath('/inbox');
    return {
      ok: true,
      message: mode === 'render' ? 'Drawing the files again.' : 'Writing a new version.',
    };
  } catch (e) {
    return toState('asset.restart', e);
  }
}

export async function approveAssetAction(
  assetId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const scope = scopeFor(actor);
    const { asset, review } = await approveAsset(
      prisma,
      actor,
      assetId,
      optStr(formData.get('reason')),
      scope,
    );
    try {
      await emitAssetApproved({
        // approveAsset only reaches assets in the actor's organisation.
        organizationId: actor.organizationId,
        brandId: asset.brandId,
        assetId: asset.id,
        actorId: actor.id,
        reviewId: review.id,
        version: review.version,
        approvedAt: review.createdAt.toISOString(),
      });
    } catch (emitErr) {
      logger.warn({ err: emitErr, assetId }, 'Best-effort asset.approved emit failed');
    }
    revalidatePath(`/assets/${assetId}`);
    revalidatePath('/assets');
    revalidatePath('/inbox');
    return {
      ok: true,
      message: `Approved v${asset.currentVersion}. You can download the files now.`,
    };
  } catch (e) {
    return toState('asset.approve', e);
  }
}

export async function requestAssetChangesAction(
  assetId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const scope = scopeFor(actor);
    await requestAssetChanges(
      prisma,
      actor,
      assetId,
      optStr(formData.get('reason')) ?? 'Changes requested',
      scope,
    );
    revalidatePath(`/assets/${assetId}`);
    revalidatePath('/assets');
    revalidatePath('/inbox');
    return { ok: true, message: 'Changes requested.' };
  } catch (e) {
    return toState('asset.requestChanges', e);
  }
}

export async function rejectAssetAction(
  assetId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const scope = scopeFor(actor);
    const detail = await getAsset(prisma, actor, assetId, scope);
    if (!detail) return { ok: false, error: 'Asset not found.' };
    await rejectAsset(prisma, actor, assetId, optStr(formData.get('reason')) ?? 'Rejected', scope);
    revalidatePath(`/assets/${assetId}`);
    revalidatePath('/assets');
    revalidatePath('/inbox');
    return { ok: true, message: 'Rejected.' };
  } catch (e) {
    return toState('asset.reject', e);
  }
}

export async function createCampaignAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const { scope } = await getActiveBrandContext(actor);
    const brandId = optStr(formData.get('brandId')) ?? scope.brandId;
    if (!brandId) {
      return { ok: false, error: 'Create or select a brand first.' };
    }
    const language = optStr(formData.get('language')) ?? 'en';
    const counts: Array<{ kind: AssetKind; count: number }> = [
      { kind: 'POST', count: Number(str(formData.get('postCount')) || 0) },
      { kind: 'CAROUSEL', count: Number(str(formData.get('carouselCount')) || 0) },
      { kind: 'STORY', count: Number(str(formData.get('storyCount')) || 0) },
      { kind: 'SLIDES', count: Number(str(formData.get('slidesCount')) || 0) },
      { kind: 'REEL', count: Number(str(formData.get('reelCount')) || 0) },
    ];
    const plan = counts
      .filter((c) => Number.isFinite(c.count) && c.count > 0)
      .map((c) => ({
        ...defaultTemplateForKind(c.kind),
        kind: c.kind,
        count: Math.min(10, Math.round(c.count)),
        language,
      }));
    if (plan.length === 0) {
      plan.push({ ...defaultTemplateForKind('CAROUSEL'), kind: 'CAROUSEL', count: 1, language });
    }

    const brand = await getBrand(prisma, actor, brandId);
    if (!brand) return { ok: false, error: 'Brand not found.' };
    const campaign = await createCampaign(
      prisma,
      actor,
      {
        brandId,
        title: str(formData.get('title')),
        source: 'MANUAL',
        notes: optStr(formData.get('notes')),
        plan,
      },
      scope,
    );
    await requestCampaignWork({
      organizationId: brand.organizationId,
      brandId,
      campaignId: campaign.id,
      actorId: actor.id,
    });

    revalidatePath('/campaigns');
    revalidatePath('/assets');
    return {
      ok: true,
      message: `Writing the brief and content for "${campaign.title}". Open the campaign to follow along.`,
    };
  } catch (e) {
    return toState('campaign.create', e);
  }
}

export async function saveCampaignBriefAction(
  campaignId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const scope = scopeFor(actor);
    const keyPoints = str(formData.get('keyPoints'))
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (keyPoints.length < 3) {
      return { ok: false, error: 'Write at least 3 key points, one per line.' };
    }
    const campaign = await getCampaign(prisma, actor, campaignId, scope);
    if (!campaign) return { ok: false, error: 'Campaign not found.' };

    await saveCampaignBrief(
      prisma,
      actor,
      campaignId,
      {
        topic: str(formData.get('topic')),
        angle: str(formData.get('angle')),
        audience: str(formData.get('audience')),
        coreMessage: str(formData.get('coreMessage')).slice(0, 200),
        keyPoints: keyPoints.slice(0, 7),
        // Not editable here, so carry them over instead of wiping them.
        facts: campaign.brief?.facts ?? [],
        cta: {
          text: optStr(formData.get('ctaText')) ?? 'Learn more',
          ...(campaign.brief?.cta.url ? { url: campaign.brief.cta.url } : {}),
        },
        keywords: campaign.brief?.keywords ?? [],
        doNotSay: campaign.brief?.doNotSay ?? [],
      },
      scope,
    );
    revalidatePath(`/campaigns/${campaignId}`);
    return { ok: true, message: 'Campaign brief saved.' };
  } catch (e) {
    return toState('campaign.briefSave', e);
  }
}

export async function fanOutCampaignAssetsAction(
  campaignId: string,
  _prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const scope = scopeFor(actor);
    const target = await assertCampaignInScope(prisma, campaignId, scope);
    const tenant = { organizationId: target.organizationId, brandId: target.brandId };
    authorize(actor, 'campaign.update', tenant);
    // The old error is about the previous run; a new one is written if this fails too.
    // Filtered by scope as well as id, so the write cannot reach another tenant.
    await prisma.campaign.updateMany({
      where: { ...campaignWhere(scope), id: campaignId },
      data: { lastError: null },
    });
    await requestCampaignWork({ ...tenant, campaignId, actorId: actor.id });
    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath('/assets');
    return { ok: true, message: 'Creating whatever the plan still needs.' };
  } catch (e) {
    return toState('campaign.fanOut', e);
  }
}

export async function repurposeArticleAction(
  articleId: string,
  _prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    // The article page opens any brand's article, so its button must work there too.
    const scope = scopeFor(actor);
    const { campaign, createdAssetIds } = await repurposeArticleIntoCampaign(
      prisma,
      actor,
      articleId,
      scope,
    );
    const target = await assertCampaignInScope(prisma, campaign.id, scope);
    await requestCampaignWork({
      organizationId: target.organizationId,
      brandId: target.brandId,
      campaignId: campaign.id,
      actorId: actor.id,
    });
    revalidatePath('/campaigns');
    revalidatePath('/assets');
    revalidatePath(`/articles/${articleId}`);
    return {
      ok: true,
      message: `Writing ${createdAssetIds.length} social assets from this article. Find them under Campaigns.`,
    };
  } catch (e) {
    return toState('article.repurpose', e);
  }
}

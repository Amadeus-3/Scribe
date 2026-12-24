import 'server-only';
import { EventSchemas, Inngest } from 'inngest';
import {
  PIPELINE_EVENTS,
  UserFacingError,
  logger,
  failArticleRegeneration,
  prisma,
  releaseKeyword,
  ArticleApprovedDataSchema,
  AssetApprovedDataSchema,
  AssetGenerateRequestedDataSchema,
  BrandExtractRequestedDataSchema,
  CampaignRequestedDataSchema,
  KeywordClaimedDataSchema,
  RegenerateRequestedDataSchema,
  TickRequestedDataSchema,
  type Actor,
  type ArticleApprovedEmitter,
  type ArticleApprovedData,
  type AssetApprovedData,
  type AssetGenerateRequestedData,
  type BrandExtractRequestedData,
  type CampaignRequestedData,
  type ClaimedKeyword,
  type RegenerateRequestedData,
  type TickRequestedData,
} from '@scribe/core';

/**
 * Outbound-only Inngest client for the dashboard.
 *
 * The dashboard SENDS events; the worker SERVES them. There is deliberately no
 * `/api/inngest` route here: the auth middleware matcher would gate it, and
 * excluding it from the matcher would create a second, unauthenticated entry
 * point into publish logic. Sending needs no route.
 *
 * `import 'server-only'` keeps this out of the client bundle graph.
 */
const inngest = new Inngest({
  id: 'scribe-web',
  schemas: new EventSchemas().fromZod({
    [PIPELINE_EVENTS.articleApproved]: { data: ArticleApprovedDataSchema },
    [PIPELINE_EVENTS.keywordClaimed]: { data: KeywordClaimedDataSchema },
    [PIPELINE_EVENTS.regenerateRequested]: { data: RegenerateRequestedDataSchema },
    [PIPELINE_EVENTS.tickRequested]: { data: TickRequestedDataSchema },
    [PIPELINE_EVENTS.assetApproved]: { data: AssetApprovedDataSchema },
    [PIPELINE_EVENTS.assetGenerateRequested]: { data: AssetGenerateRequestedDataSchema },
    [PIPELINE_EVENTS.campaignRequested]: { data: CampaignRequestedDataSchema },
    [PIPELINE_EVENTS.brandExtractRequested]: { data: BrandExtractRequestedDataSchema },
  }),
});

/**
 * Announce that a human approved an article.
 *
 * The event id is keyed on `reviewId`, NOT on version: a genuine re-approval
 * after a failed publish carries the same version and must not be swallowed by
 * Inngest's dedupe. Duplicate publishing is prevented at the CMS boundary by
 * the deterministic idempotency key instead.
 */
export const emitArticleApproved: ArticleApprovedEmitter = async (payload: ArticleApprovedData) => {
  await inngest.send({
    name: PIPELINE_EVENTS.articleApproved,
    id: `${PIPELINE_EVENTS.articleApproved}:${payload.reviewId}`,
    data: payload,
  });
};

/** Ask the autopilot to evaluate now instead of waiting for the next tick. */
export async function emitTickRequested(data: TickRequestedData): Promise<void> {
  await inngest.send({ name: PIPELINE_EVENTS.tickRequested, data });
}

export async function emitAssetApproved(data: AssetApprovedData): Promise<void> {
  await inngest.send({
    name: PIPELINE_EVENTS.assetApproved,
    id: `${PIPELINE_EVENTS.assetApproved}:${data.reviewId}`,
    data,
  });
}

/**
 * The saved work is safe even when the job queue is down, so say that instead of
 * surfacing a bare network error.
 */
async function sendWork(send: () => Promise<unknown>): Promise<void> {
  try {
    await send();
  } catch (cause) {
    logger.error(
      { errorType: cause instanceof Error ? cause.name : typeof cause },
      'job queue unreachable',
    );
    throw new UserFacingError(
      'Saved, but the background worker could not be reached. Open it and press the button to start again.',
      { cause },
    );
  }
}

/** Ask the worker to write ("generate") or only draw ("render") an asset. */
export async function requestAssetWork(data: AssetGenerateRequestedData): Promise<void> {
  await sendWork(() => inngest.send({ name: PIPELINE_EVENTS.assetGenerateRequested, data }));
}

const NOT_STARTED_MESSAGE =
  'The background worker could not be reached, so nothing was started. Try again in a minute.';

/**
 * Ask the worker to draft one claimed keyword: the same event the autopilot
 * sends, so the article gets the same images, taxonomy and review gate. If the
 * request cannot be sent the claim is dropped, or the keyword would look like
 * it is being written while nobody writes it.
 */
export async function requestArticleWork(
  keyword: ClaimedKeyword,
  request: { organizationId: string; from: 'calendar' | 'dashboard'; instructions?: string },
): Promise<void> {
  try {
    await inngest.send({
      name: PIPELINE_EVENTS.keywordClaimed,
      data: {
        siteId: keyword.siteId,
        keywordId: keyword.id,
        term: keyword.term,
        source: keyword.source,
        claimedAt: new Date().toISOString(),
        tickId: request.from,
        ...(request.instructions ? { instructions: request.instructions } : {}),
      },
    });
  } catch (cause) {
    logger.error(
      { errorType: cause instanceof Error ? cause.name : typeof cause },
      'job queue unreachable',
    );
    await releaseKeyword(prisma, keyword.id, 'QUEUED', request.organizationId);
    throw new UserFacingError(NOT_STARTED_MESSAGE, { cause });
  }
}

/** Ask the worker for a rewrite that requestArticleRegeneration has just noted. */
export async function requestRegenerationWork(
  actor: Actor,
  data: RegenerateRequestedData,
): Promise<void> {
  try {
    await inngest.send({ name: PIPELINE_EVENTS.regenerateRequested, data });
  } catch (cause) {
    logger.error(
      { errorType: cause instanceof Error ? cause.name : typeof cause },
      'job queue unreachable',
    );
    await failArticleRegeneration(prisma, actor, data.articleId, NOT_STARTED_MESSAGE);
    throw new UserFacingError(NOT_STARTED_MESSAGE, { cause });
  }
}

/** Ask the worker to write a campaign's brief and everything in its plan. */
export async function requestCampaignWork(data: CampaignRequestedData): Promise<void> {
  await sendWork(() => inngest.send({ name: PIPELINE_EVENTS.campaignRequested, data }));
}

export async function emitBrandExtractRequested(data: BrandExtractRequestedData): Promise<void> {
  await inngest.send({ name: PIPELINE_EVENTS.brandExtractRequested, data });
}

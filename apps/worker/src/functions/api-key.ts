import { getOpenRouterApiKey, logger, prisma, type Actor } from '@scribe/core';

/** A stored key that cannot be read is treated as missing: saving it again fixes both. */
export async function readApiKey(actor: Actor): Promise<string | undefined> {
  try {
    return await getOpenRouterApiKey(prisma, actor);
  } catch (error) {
    logger.error(
      {
        organizationId: actor.organizationId,
        error: error instanceof Error ? error.name : 'unknown',
      },
      'stored OpenRouter key could not be read',
    );
    return undefined;
  }
}

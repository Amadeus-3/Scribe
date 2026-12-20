import { NonRetriableError } from 'inngest';
import {
  EventTenantMismatchError,
  logger,
  resolveEventTenant,
  type EventEntity,
  type EventTenant,
  type EventTenantClaim,
  type PrismaClient,
} from '@scribe/core';

/**
 * The tenant an event's entity belongs to, read from the database, never from
 * the payload. Every event-driven step acts as `systemActorFor` the result.
 *
 * A payload that names a different tenant than its entity is a bug or a forged
 * event. Retrying cannot fix it, so it stops the run with NonRetriableError,
 * and it is logged as an error because nothing legitimate sends one. Returns
 * null when the entity is gone.
 */
export async function eventTenant(
  db: PrismaClient,
  entity: EventEntity,
  claimed: EventTenantClaim = {},
): Promise<EventTenant | null> {
  try {
    return await resolveEventTenant(db, entity, claimed);
  } catch (e) {
    if (e instanceof EventTenantMismatchError) {
      logger.error(
        { entityKind: entity.kind, entityId: entity.id, claimed },
        'event payload names a different tenant than its entity; refusing it',
      );
      throw new NonRetriableError(e.message, { cause: e });
    }
    throw e;
  }
}

/**
 * For onFailure handlers: the entity's tenant, or null when the entity is gone
 * or the payload names another tenant. On null the handler must change
 * nothing, or a forged event could still mark another tenant's work failed
 * through the failure path.
 */
export async function eventTenantForFailure(
  db: PrismaClient,
  entity: EventEntity,
  claimed: EventTenantClaim = {},
): Promise<EventTenant | null> {
  try {
    return await resolveEventTenant(db, entity, claimed);
  } catch (e) {
    if (e instanceof EventTenantMismatchError) return null;
    throw e;
  }
}

/** The scope a step works in, built from the database-derived tenant. */
export function tenantScope(tenant: EventTenant): { organizationId: string; brandId: string } {
  return { organizationId: tenant.organizationId, brandId: tenant.brandId };
}

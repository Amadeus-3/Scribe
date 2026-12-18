import type { Organization, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import type { Db } from '../db/types';

export const DEFAULT_ORGANIZATION_ID = 'org_default';
export const DEFAULT_ORGANIZATION_SLUG = 'default';
export const DEFAULT_ORGANIZATION_NAME = 'Default Organization';

const OrganizationNameSchema = z.string().trim().min(1, 'Organization name is required.').max(120);

/**
 * Ensures the singleton self-hosted organization exists. Safe to call inside
 * idempotent setup paths and transactions.
 */
export async function ensureDefaultOrganization(db: Db): Promise<Organization> {
  return db.organization.upsert({
    where: { id: DEFAULT_ORGANIZATION_ID },
    create: {
      id: DEFAULT_ORGANIZATION_ID,
      name: DEFAULT_ORGANIZATION_NAME,
      slug: DEFAULT_ORGANIZATION_SLUG,
      plan: 'self_hosted',
    },
    update: {},
  });
}

export async function getDefaultOrganization(db: Db): Promise<Organization> {
  return ensureDefaultOrganization(db);
}

export async function updateOrganizationName(
  db: PrismaClient,
  actor: Actor,
  organizationId: string,
  rawName: string,
): Promise<Organization> {
  authorize(actor, 'settings.update', { organizationId });
  const name = OrganizationNameSchema.parse(rawName);
  return db.$transaction(async (tx) => {
    const updated = await tx.organization.update({
      where: { id: organizationId },
      data: { name },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'organization.updated',
      entityType: 'Organization',
      entityId: organizationId,
      organizationId,
      metadata: { name },
    });
    return updated;
  });
}

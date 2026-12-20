import { randomBytes } from 'node:crypto';
import type { Organization, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { authorize, type Actor } from '../auth/authorize';
import { setSetting } from '../domain/settings';
import type { Db } from '../db/types';
import {
  DEFAULT_ORGANIZATION_ID,
  DEFAULT_ORGANIZATION_NAME,
  ensureDefaultOrganization,
  updateOrganizationName,
} from './organization';
import { platformConfig, platformOrganizationId } from './platform';

/**
 * A workspace is an Organization created by a sign-up. Its first member is its
 * ADMIN; everything it owns hangs off it and is invisible to other workspaces.
 */
export const WorkspaceNameSchema = z
  .string()
  .trim()
  .min(1, 'Name your workspace.')
  .max(120, 'Keep the workspace name under 120 characters.');

/** URL-safe slug with a random suffix, so two "Acme" workspaces never collide. */
export function workspaceSlug(name: string): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/g, '') || 'workspace';
  return `${base}-${randomBytes(4).toString('hex')}`;
}

/** "Ana Lopez" → "Ana's workspace"; falls back to the email's local part. */
export function defaultWorkspaceName(name: string | null | undefined, email: string): string {
  const first = name?.trim().split(/\s+/)[0];
  const who = first && first.length > 0 ? first : (email.split('@')[0] ?? 'My');
  return `${who.slice(0, 60)}'s workspace`;
}

/**
 * Create a workspace inside the caller's transaction. Its monthly AI budget is
 * seeded at the per-workspace cap, so its Settings show what it may really
 * spend (the budget guard enforces the cap either way).
 */
export async function createWorkspace(tx: Db, rawName: string): Promise<Organization> {
  const name = WorkspaceNameSchema.parse(rawName);
  const organization = await tx.organization.create({
    data: { name, slug: workspaceSlug(name), plan: 'hosted' },
  });
  const cap = platformConfig().orgMonthlyCapUsd;
  if (cap > 0) await setSetting(tx, 'monthly_budget_usd', cap, organization.id);
  return organization;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  /** The operator's workspace: manages AI keys and email for everyone, not capped. */
  isPlatform: boolean;
  /** The monthly AI budget this workspace may set at most (null = no cap). */
  monthlyBudgetCapUsd: number | null;
}

/** The actor's own workspace, for Settings. */
export async function getWorkspaceForActor(
  db: PrismaClient,
  actor: Actor,
): Promise<WorkspaceSummary> {
  authorize(actor, 'settings.read', { organizationId: actor.organizationId });
  const org = await db.organization.findUniqueOrThrow({
    where: { id: actor.organizationId },
    select: { id: true, name: true },
  });
  const platform = platformConfig();
  const isPlatform = org.id === platform.platformOrganizationId;
  return {
    id: org.id,
    name: org.name,
    isPlatform,
    monthlyBudgetCapUsd: isPlatform ? null : platform.orgMonthlyCapUsd,
  };
}

/** Rename the actor's own workspace (ADMIN; audited by updateOrganizationName). */
export async function renameWorkspace(
  db: PrismaClient,
  actor: Actor,
  name: unknown,
): Promise<Organization> {
  return updateOrganizationName(db, actor, actor.organizationId, WorkspaceNameSchema.parse(name));
}

/**
 * The operator's workspace, created by /setup. Usually the default
 * organisation; a custom PLATFORM_ORGANIZATION_ID gets its own row.
 */
export async function ensurePlatformOrganization(tx: Db): Promise<Organization> {
  const id = platformOrganizationId();
  if (id === DEFAULT_ORGANIZATION_ID) return ensureDefaultOrganization(tx);
  return tx.organization.upsert({
    where: { id },
    create: {
      id,
      name: DEFAULT_ORGANIZATION_NAME,
      slug: workspaceSlug('platform'),
      plan: 'self_hosted',
    },
    update: {},
  });
}

/** Members of the operator's workspace; 0 means /setup has not been done. */
export async function platformMemberCount(db: Db): Promise<number> {
  return db.user.count({ where: { organizationId: platformOrganizationId() } });
}

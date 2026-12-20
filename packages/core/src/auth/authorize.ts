import type { Role } from '@prisma/client';

/**
 * Single source of authorization (Spec §10.1.4, §1.4). Every mutating server
 * action calls `authorize(actor, action)`; UI hiding is never the gate.
 *
 * `Action` is derived from the canonical `ACTIONS` list, so the ADMIN "all"
 * set below can never silently fall out of sync when an action is added.
 */
export const ACTIONS = [
  'brand.read',
  'brand.create',
  'brand.update',
  'brand.archive',
  'brandKit.read',
  'brandKit.update',
  'media.read',
  'media.upload',
  'media.delete',
  'campaign.read',
  'campaign.create',
  'campaign.update',
  'campaign.archive',
  'asset.read',
  'asset.create',
  'asset.edit',
  'asset.approve',
  'asset.requestChanges',
  'asset.reject',
  'asset.export',
  'asset.archive',
  'clientShare.read',
  'clientShare.manage',
  'site.read',
  'site.create',
  'site.update',
  'site.delete',
  'site.credentials.manage',
  'styleGuide.read',
  'styleGuide.update',
  'keyword.read',
  'keyword.create',
  'keyword.update',
  'keyword.delete',
  'article.read',
  'article.create',
  'article.edit',
  'article.approve',
  'article.requestChanges',
  'article.reject',
  'article.publish',
  'article.archive',
  'brief.approve',
  'brief.reject',
  'settings.read',
  'settings.update',
  'user.manage',
  'auditLog.read',
] as const;

export type Action = (typeof ACTIONS)[number];

export interface ResourceScope {
  organizationId?: string;
  brandId?: string;
}

export interface Actor {
  id: string;
  role: Role;
  /**
   * The one organisation this actor acts in. Required: every tenant query is
   * scoped by it (`resolveScope`), and `authorize()` refuses any resource that
   * names another organisation.
   */
  organizationId: string;
  brandIds?: readonly string[];
}

// Read-only surface — available to every role.
const READ_ACTIONS: readonly Action[] = [
  'brand.read',
  'brandKit.read',
  'media.read',
  'campaign.read',
  'asset.read',
  'clientShare.read',
  'site.read',
  'styleGuide.read',
  'keyword.read',
  'article.read',
  'settings.read',
  'auditLog.read',
];

// EDITOR: reviews, edits, approves/rejects articles, assets, and briefs (Spec §1.4).
// No credential, user, settings, site, style-guide, brandKit, or keyword management.
const EDITOR_ACTIONS: readonly Action[] = [
  ...READ_ACTIONS,
  'media.upload',
  'asset.edit',
  'asset.approve',
  'asset.requestChanges',
  'asset.reject',
  'asset.export',
  'asset.archive',
  'clientShare.manage',
  'article.edit',
  'article.approve',
  'article.requestChanges',
  'article.reject',
  'article.archive',
  'brief.approve',
  'brief.reject',
];

const ROLE_ACTIONS: Record<Role, ReadonlySet<Action>> = {
  ADMIN: new Set(ACTIONS), // full access
  EDITOR: new Set(EDITOR_ACTIONS),
  VIEWER: new Set(READ_ACTIONS),
};

export class AuthorizationError extends Error {
  readonly action: Action;
  readonly role: Role;
  constructor(actor: Actor, action: Action, detail?: string) {
    super(detail ?? `Role ${actor.role} is not permitted to perform "${action}"`);
    this.name = 'AuthorizationError';
    this.action = action;
    this.role = actor.role;
  }
}

/** Pure predicate: may this role perform this action? */
export function can(role: Role, action: Action): boolean {
  return ROLE_ACTIONS[role].has(action);
}

/** Enforce authorization (role + optional tenant resource scope); throws AuthorizationError when denied. */
export function authorize(actor: Actor, action: Action, resource?: ResourceScope): void {
  if (!can(actor.role, action)) {
    throw new AuthorizationError(actor, action);
  }
  if (resource?.organizationId && actor.organizationId !== resource.organizationId) {
    throw new AuthorizationError(actor, action, 'Resource belongs to a different organization');
  }
  if (resource?.brandId && actor.brandIds && !actor.brandIds.includes(resource.brandId)) {
    throw new AuthorizationError(actor, action, 'Resource belongs to a different brand');
  }
}

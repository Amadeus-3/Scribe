import type { AssetStatus, MediaAsset, Prisma } from '@prisma/client';
import type { Actor } from '../auth/authorize';
import type { Db } from '../db/types';
import {
  IllegalStateTransitionError,
  actorClassOf,
  createStateMachine,
  type ActorClass,
  type StateTransitionRule,
} from '../domain/state-machine';

export type AssetActorClass = ActorClass;

/** Human approval proof for MediaAsset status/export gating. */
export const ASSET_APPROVAL_GRANT = Symbol('ASSET_APPROVAL_GRANT');
export type AssetApprovalGrant = typeof ASSET_APPROVAL_GRANT;

const ARCHIVE_EDGE: StateTransitionRule<AssetStatus, AssetApprovalGrant> = {
  to: 'ARCHIVED',
  allow: 'human',
};

export const ASSET_TRANSITIONS: Record<
  AssetStatus,
  readonly StateTransitionRule<AssetStatus, AssetApprovalGrant>[]
> = {
  PLANNED: [{ to: 'QUEUED', allow: 'human' }, ARCHIVE_EDGE],
  QUEUED: [
    { to: 'GENERATING', allow: 'system' },
    { to: 'GENERATING', allow: 'mcp' },
    { to: 'RENDERING', allow: 'system' },
    ARCHIVE_EDGE,
  ],
  GENERATING: [
    { to: 'RENDERING', allow: 'system' },
    { to: 'GENERATION_FAILED', allow: 'system' },
    ARCHIVE_EDGE,
  ],
  GENERATION_FAILED: [{ to: 'QUEUED', allow: 'human' }, ARCHIVE_EDGE],
  RENDERING: [
    { to: 'PENDING_REVIEW', allow: 'system' },
    { to: 'RENDER_FAILED', allow: 'system' },
    ARCHIVE_EDGE,
  ],
  RENDER_FAILED: [{ to: 'QUEUED', allow: 'human' }, ARCHIVE_EDGE],
  PENDING_REVIEW: [
    {
      to: 'APPROVED',
      allow: 'human',
      validateGuard: ({ grant }) =>
        grant === ASSET_APPROVAL_GRANT
          ? null
          : 'ASSET_APPROVAL_GRANT is required to approve an asset',
    },
    { to: 'CHANGES_REQUESTED', allow: 'human' },
    { to: 'REJECTED', allow: 'human' },
    { to: 'RENDERING', allow: 'human' },
    { to: 'RENDERING', allow: 'mcp' },
    ARCHIVE_EDGE,
  ],
  CHANGES_REQUESTED: [
    { to: 'RENDERING', allow: 'human' },
    { to: 'RENDERING', allow: 'mcp' },
    { to: 'QUEUED', allow: 'human' },
    { to: 'REJECTED', allow: 'human' },
    ARCHIVE_EDGE,
  ],
  APPROVED: [
    { to: 'RENDERING', allow: 'human' },
    { to: 'PENDING_REVIEW', allow: 'human' },
    ARCHIVE_EDGE,
  ],
  REJECTED: [{ to: 'QUEUED', allow: 'human' }, ARCHIVE_EDGE],
  ARCHIVED: [],
};

export class IllegalAssetTransitionError extends IllegalStateTransitionError<AssetStatus> {
  constructor(from: AssetStatus, to: AssetStatus, actorClass: ActorClass, detail?: string) {
    super(from, to, actorClass, detail, 'asset');
    this.name = 'IllegalAssetTransitionError';
  }
}

export const assetStateMachine = createStateMachine<AssetStatus, AssetApprovalGrant>({
  entityType: 'MediaAsset',
  entityLabel: 'asset',
  defaultAction: 'asset.transition',
  transitions: ASSET_TRANSITIONS,
  createError: (from, to, actorClass, detail) =>
    new IllegalAssetTransitionError(from, to, actorClass, detail),
});

export { actorClassOf };

export interface TransitionAssetOptions {
  action?: string;
  reason?: string;
  renderError?: string | null;
  qaReport?: Prisma.InputJsonValue;
  grant?: AssetApprovalGrant;
  organizationId?: string;
  metadata?: Record<string, unknown>;
}

export async function transitionAsset(
  db: Db,
  asset: Pick<MediaAsset, 'id' | 'brandId' | 'status'>,
  to: AssetStatus,
  actor: Actor,
  options: TransitionAssetOptions = {},
): Promise<MediaAsset> {
  return assetStateMachine.executeTransition(db, {
    entity: asset,
    to,
    actor,
    grant: options.grant,
    action: options.action,
    reason: options.reason,
    // The audit row always names an organisation: the actor only ever acts
    // inside its own, so it is the right one when a caller does not say.
    organizationId: options.organizationId ?? actor.organizationId,
    brandId: asset.brandId,
    metadata: options.metadata,
    applyUpdate: (tx) =>
      tx.mediaAsset.update({
        where: { id: asset.id },
        data: {
          status: to,
          ...(options.renderError !== undefined ? { renderError: options.renderError } : {}),
          ...(options.qaReport !== undefined ? { qaReport: options.qaReport } : {}),
        },
      }),
  });
}

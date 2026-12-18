import type { Prisma } from '@prisma/client';
import type { Actor } from '../auth/authorize';
import { isMcpActor } from '../auth/mcp-actor';
import { auditActorFields, isSystemActor } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import type { Db } from '../db/types';

export type ActorClass = 'human' | 'system' | 'mcp';

export function actorClassOf(actor: Actor): ActorClass {
  if (isSystemActor(actor)) return 'system';
  if (isMcpActor(actor)) return 'mcp';
  return 'human';
}

export interface StateTransitionRule<S extends string, G = never> {
  to: S;
  allow: ActorClass | 'any';
  /** Optional capability/domain guard. Return an error detail string to reject. */
  validateGuard?: (ctx: {
    from: S;
    to: S;
    actorClass: ActorClass;
    entityId: string;
    grant?: G;
  }) => string | null;
}

export class IllegalStateTransitionError<S extends string = string> extends Error {
  readonly from: S;
  readonly to: S;
  readonly actorClass: ActorClass;

  constructor(
    from: S,
    to: S,
    actorClass: ActorClass,
    detail?: string,
    entityLabel = 'state',
  ) {
    super(
      `Illegal ${entityLabel} transition ${from} -> ${to} for ${actorClass} actor${
        detail ? `: ${detail}` : ''
      }.`,
    );
    this.name = 'IllegalStateTransitionError';
    this.from = from;
    this.to = to;
    this.actorClass = actorClass;
  }
}

export interface StateMachineConfig<S extends string, G = never> {
  entityType: string;
  entityLabel?: string;
  defaultAction: string;
  transitions: Record<S, readonly StateTransitionRule<S, G>[]>;
  createError?: (from: S, to: S, actorClass: ActorClass, detail?: string) => Error;
}

export interface ExecuteTransitionParams<S extends string, TEntity extends { id: string; status: S }, G = never> {
  entity: { id: string; status: S };
  to: S;
  actor: Actor;
  grant?: G;
  action?: string;
  reason?: string;
  organizationId?: string | null;
  brandId?: string | null;
  metadata?: Record<string, unknown>;
  applyUpdate: (tx: Db) => Promise<TEntity>;
}

/**
 * Deny-by-default state machine factory shared by articles and media assets.
 * Enforces legal edges, actor-class restrictions, optional capability guards,
 * and atomic audit logging in the same transaction as the state write.
 */
export function createStateMachine<S extends string, G = never>(
  config: StateMachineConfig<S, G>,
) {
  const { entityType, defaultAction, transitions } = config;
  const makeError =
    config.createError ??
    ((from: S, to: S, actorClass: ActorClass, detail?: string) =>
      new IllegalStateTransitionError(from, to, actorClass, detail, config.entityLabel));

  function findRule(
    from: S,
    to: S,
    actorClass: ActorClass,
  ): StateTransitionRule<S, G> | undefined {
    return transitions[from].find(
      (rule) => rule.to === to && (rule.allow === 'any' || rule.allow === actorClass),
    );
  }

  function allRules(): Array<{ from: S; rule: StateTransitionRule<S, G> }> {
    const statuses = Object.keys(transitions) as S[];
    return statuses.flatMap((from) => transitions[from].map((rule) => ({ from, rule })));
  }

  function assertCanTransition(
    from: S,
    to: S,
    actor: Actor,
    entityId: string,
    grant?: G,
  ): StateTransitionRule<S, G> {
    const actorClass = actorClassOf(actor);
    const rule = findRule(from, to, actorClass);
    if (!rule) {
      throw makeError(from, to, actorClass);
    }
    if (rule.validateGuard) {
      const detail = rule.validateGuard({ from, to, actorClass, entityId, grant });
      if (detail !== null) {
        throw makeError(from, to, actorClass, detail);
      }
    }
    return rule;
  }

  function assertTargetsRestrictedTo(targets: readonly S[], allowed: ActorClass): void {
    const targetSet = new Set<S>(targets);
    for (const { from, rule } of allRules()) {
      if (targetSet.has(rule.to) && rule.allow !== allowed) {
        throw new Error(
          `${entityType} transition ${from} -> ${rule.to} allows "${rule.allow}", expected "${allowed}".`,
        );
      }
    }
  }

  async function executeTransition<TEntity extends { id: string; status: S }>(
    db: Db,
    params: ExecuteTransitionParams<S, TEntity, G>,
  ): Promise<TEntity> {
    assertCanTransition(
      params.entity.status,
      params.to,
      params.actor,
      params.entity.id,
      params.grant,
    );

    const run = async (tx: Db): Promise<TEntity> => {
      const updated = await params.applyUpdate(tx);

      await recordAudit(tx, {
        ...auditActorFields(params.actor),
        action: params.action ?? defaultAction,
        entityType,
        entityId: params.entity.id,
        ...(params.organizationId !== undefined ? { organizationId: params.organizationId } : {}),
        ...(params.brandId !== undefined ? { brandId: params.brandId } : {}),
        metadata: {
          from: params.entity.status,
          to: params.to,
          ...(params.reason ? { reason: params.reason } : {}),
          ...(params.metadata ?? {}),
        } as Prisma.InputJsonValue,
      });

      return updated;
    };

    return '$transaction' in db ? db.$transaction((tx) => run(tx)) : run(db);
  }

  return {
    transitions,
    findRule,
    allRules,
    assertCanTransition,
    assertTargetsRestrictedTo,
    executeTransition,
  };
}

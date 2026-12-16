import type { Article, ArticleStatus, Prisma } from '@prisma/client';
import type { Actor } from '../auth/authorize';
import { isPublishGrant, type PublishGrant } from '../auth/human-actor';
import type { Db } from '../db/types';
import {
  IllegalStateTransitionError,
  actorClassOf,
  createStateMachine,
  type ActorClass,
  type StateTransitionRule,
} from './state-machine';

export { actorClassOf, type ActorClass };

/**
 * The article state machine (Spec §2.2, CLAUDE.md domain rules).
 *
 * Built on the shared `createStateMachine` factory so articles and media assets
 * enforce the same deny-by-default actor-class and atomic-audit invariants.
 */
export interface TransitionRule {
  to: ArticleStatus;
  allow: ActorClass | 'any';
  /** Requires a PublishGrant, which only assertHumanPublishActor can mint. */
  requiresPublishGrant?: boolean;
}

const HUMAN_TERMINALS: TransitionRule[] = [
  { to: 'REJECTED', allow: 'human' },
  { to: 'ARCHIVED', allow: 'human' },
];

export const TRANSITIONS: Record<ArticleStatus, readonly TransitionRule[]> = {
  QUEUED: [
    { to: 'BRIEFED', allow: 'system' },
    { to: 'DRAFTING', allow: 'system' },
    // Human draft creation, autopilot (`system`), and MCP `submit_article_draft`
    // all create articles in QUEUED and transition into PENDING_REVIEW via
    // transitionArticle; none can reach human-only terminals.
    { to: 'PENDING_REVIEW', allow: 'any' },
    ...HUMAN_TERMINALS,
  ],
  BRIEFED: [
    { to: 'BRIEF_APPROVED', allow: 'any' },
    { to: 'DRAFTING', allow: 'system' },
    ...HUMAN_TERMINALS,
  ],
  BRIEF_APPROVED: [{ to: 'DRAFTING', allow: 'system' }, ...HUMAN_TERMINALS],
  DRAFTING: [
    { to: 'DRAFTED', allow: 'system' },
    { to: 'QA_FAILED', allow: 'system' },
    { to: 'ARCHIVED', allow: 'human' },
  ],
  DRAFTED: [
    { to: 'QA_PASSED', allow: 'system' },
    { to: 'QA_FAILED', allow: 'system' },
    { to: 'PENDING_REVIEW', allow: 'system' },
    { to: 'ARCHIVED', allow: 'human' },
  ],
  QA_PASSED: [{ to: 'PENDING_REVIEW', allow: 'system' }, { to: 'ARCHIVED', allow: 'human' }],
  QA_FAILED: [
    { to: 'DRAFTING', allow: 'system' },
    { to: 'PENDING_REVIEW', allow: 'system' },
    ...HUMAN_TERMINALS,
  ],
  PENDING_REVIEW: [
    // The gate. Human-only, by definition of the product.
    { to: 'APPROVED', allow: 'human' },
    { to: 'CHANGES_REQUESTED', allow: 'human' },
    // Self-edge: an edit or regeneration re-opens review.
    { to: 'PENDING_REVIEW', allow: 'any' },
    ...HUMAN_TERMINALS,
  ],
  CHANGES_REQUESTED: [
    { to: 'PENDING_REVIEW', allow: 'any' },
    { to: 'APPROVED', allow: 'human' },
    ...HUMAN_TERMINALS,
  ],
  APPROVED: [
    { to: 'PUBLISHING', allow: 'human', requiresPublishGrant: true },
    // An edit to an approved article pulls it back for re-review.
    { to: 'PENDING_REVIEW', allow: 'any' },
    ...HUMAN_TERMINALS,
  ],
  PUBLISHING: [
    { to: 'PUBLISHED', allow: 'human', requiresPublishGrant: true },
    // Deliberately 'any' with no grant: the catch block must ALWAYS be able to
    // record a failure. If a guard error could fire inside the error path, an
    // article would be stranded in PUBLISHING forever.
    { to: 'PUBLISH_FAILED', allow: 'any' },
  ],
  PUBLISHED: [
    // Editing a published article re-opens review; re-approval republishes.
    { to: 'PENDING_REVIEW', allow: 'any' },
    { to: 'ARCHIVED', allow: 'human' },
  ],
  PUBLISH_FAILED: [
    { to: 'PUBLISHING', allow: 'human', requiresPublishGrant: true },
    { to: 'PENDING_REVIEW', allow: 'any' },
    ...HUMAN_TERMINALS,
  ],
  REJECTED: [
    { to: 'ARCHIVED', allow: 'human' },
    { to: 'PENDING_REVIEW', allow: 'human' },
  ],
  ARCHIVED: [],
};

export class IllegalArticleTransitionError extends IllegalStateTransitionError<ArticleStatus> {
  constructor(from: ArticleStatus, to: ArticleStatus, actorClass: ActorClass, detail?: string) {
    super(from, to, actorClass, detail, 'article');
    this.name = 'IllegalArticleTransitionError';
  }
}

function toMachineRules(
  source: Record<ArticleStatus, readonly TransitionRule[]>,
): Record<ArticleStatus, readonly StateTransitionRule<ArticleStatus, PublishGrant>[]> {
  const out = {} as Record<
    ArticleStatus,
    readonly StateTransitionRule<ArticleStatus, PublishGrant>[]
  >;
  for (const status of Object.keys(source) as ArticleStatus[]) {
    out[status] = source[status].map((rule) => ({
      to: rule.to,
      allow: rule.allow,
      ...(rule.requiresPublishGrant
        ? {
            validateGuard: ({ entityId, grant }: { entityId: string; grant?: PublishGrant }) => {
              if (!isPublishGrant(grant)) {
                return 'a verified publish grant is required';
              }
              if (grant.articleId !== entityId) {
                return 'publish grant was issued for a different article';
              }
              return null;
            },
          }
        : {}),
    }));
  }
  return out;
}

export const articleStateMachine = createStateMachine<ArticleStatus, PublishGrant>({
  entityType: 'Article',
  entityLabel: 'article',
  defaultAction: 'article.transitioned',
  transitions: toMachineRules(TRANSITIONS),
  createError: (from, to, actorClass, detail) =>
    new IllegalArticleTransitionError(from, to, actorClass, detail),
});

/** Pure predicate over the table; used by tests and by the guard below. */
export function findTransitionRule(
  from: ArticleStatus,
  to: ArticleStatus,
  actorClass: ActorClass,
): TransitionRule | undefined {
  return TRANSITIONS[from].find(
    (rule) => rule.to === to && (rule.allow === 'any' || rule.allow === actorClass),
  );
}

export interface TransitionOptions {
  /**
   * Audit action string. Pass it to preserve the established names
   * ('article.approved' is the spec's own, and the audit page reads them).
   */
  action?: string;
  reason?: string;
  organizationId?: string | null;
  brandId?: string | null;
  metadata?: Record<string, unknown>;
  /** Required for PUBLISHING and PUBLISHED. */
  publishGrant?: PublishGrant;
  /** Other Article fields to write in the same UPDATE. */
  data?: Omit<Prisma.ArticleUpdateInput, 'status'>;
}

/**
 * Validate and apply a status change, auditing it atomically.
 *
 * Accepts either a root client or a transaction client: handed the former it
 * opens its own transaction, handed the latter it joins the caller's. Either
 * way the status write and its audit row commit together (Spec §10.1.6).
 */
export async function transitionArticle(
  db: Db,
  article: Pick<Article, 'id' | 'status'>,
  to: ArticleStatus,
  actor: Actor,
  options: TransitionOptions = {},
): Promise<Article> {
  return articleStateMachine.executeTransition(db, {
    entity: article,
    to,
    actor,
    grant: options.publishGrant,
    action: options.action,
    reason: options.reason,
    organizationId: options.organizationId,
    brandId: options.brandId,
    metadata: options.metadata,
    applyUpdate: (tx) =>
      // `status` in the WHERE clause is an optimistic-concurrency guard: a racing
      // transition fails with P2025 rather than silently clobbering. This is what
      // makes a double-clicked Approve safe at the database level.
      tx.article.update({
        where: { id: article.id, status: article.status },
        data: { ...options.data, status: to },
      }),
  });
}

import { describe, expect, it, vi } from 'vitest';
import type { Actor } from '../auth/authorize';
import { asMcpActor } from '../auth/mcp-actor';
import { systemActorFor } from '../auth/system-actor';
import type { Db } from '../db/types';
import { IllegalStateTransitionError, actorClassOf, createStateMachine } from './state-machine';

type DemoStatus = 'QUEUED' | 'PENDING_REVIEW' | 'APPROVED' | 'ARCHIVED';
interface DemoGrant {
  entityId: string;
}

const human: Actor = { id: 'usr_1', role: 'ADMIN', organizationId: 'org_1' };
const SYSTEM_ACTOR = systemActorFor('org_1');
const mcp = asMcpActor(human, 'tok_1');

const machine = createStateMachine<DemoStatus, DemoGrant>({
  entityType: 'Demo',
  entityLabel: 'demo',
  defaultAction: 'demo.transitioned',
  transitions: {
    QUEUED: [{ to: 'PENDING_REVIEW', allow: 'any' }],
    PENDING_REVIEW: [
      {
        to: 'APPROVED',
        allow: 'human',
        validateGuard: ({ entityId, grant }) => {
          if (!grant) return 'grant required';
          if (grant.entityId !== entityId) return 'grant mismatch';
          return null;
        },
      },
      { to: 'ARCHIVED', allow: 'human' },
    ],
    APPROVED: [{ to: 'ARCHIVED', allow: 'human' }],
    ARCHIVED: [],
  },
});

describe('createStateMachine', () => {
  it('classifies human, system, and mcp actors', () => {
    expect(actorClassOf(human)).toBe('human');
    expect(actorClassOf(SYSTEM_ACTOR)).toBe('system');
    expect(actorClassOf(mcp)).toBe('mcp');
  });

  it('enforces transition legality and actor-class rules', () => {
    expect(machine.findRule('QUEUED', 'PENDING_REVIEW', 'system')).toBeDefined();
    expect(machine.findRule('PENDING_REVIEW', 'APPROVED', 'system')).toBeUndefined();
    expect(machine.findRule('PENDING_REVIEW', 'APPROVED', 'mcp')).toBeUndefined();

    expect(() =>
      machine.assertCanTransition('PENDING_REVIEW', 'APPROVED', SYSTEM_ACTOR, 'd1'),
    ).toThrow(IllegalStateTransitionError);

    expect(() => machine.assertCanTransition('ARCHIVED', 'PENDING_REVIEW', human, 'd1')).toThrow(
      IllegalStateTransitionError,
    );
  });

  it('enforces capability guards and surfaces guard error detail', () => {
    expect(() => machine.assertCanTransition('PENDING_REVIEW', 'APPROVED', human, 'd1')).toThrow(
      /grant required/,
    );

    expect(() =>
      machine.assertCanTransition('PENDING_REVIEW', 'APPROVED', human, 'd1', { entityId: 'd2' }),
    ).toThrow(/grant mismatch/);

    expect(
      machine.assertCanTransition('PENDING_REVIEW', 'APPROVED', human, 'd1', { entityId: 'd1' }),
    ).toBeDefined();
  });

  it('assertTargetsRestrictedTo passes when only the allowed actor class targets protected states', () => {
    expect(() => machine.assertTargetsRestrictedTo(['APPROVED'], 'human')).not.toThrow();

    const unsafeMachine = createStateMachine<DemoStatus>({
      entityType: 'Unsafe',
      defaultAction: 'unsafe.transitioned',
      transitions: {
        QUEUED: [{ to: 'APPROVED', allow: 'system' }],
        PENDING_REVIEW: [],
        APPROVED: [],
        ARCHIVED: [],
      },
    });
    expect(() => unsafeMachine.assertTargetsRestrictedTo(['APPROVED'], 'human')).toThrow(
      /allows "system"/,
    );
  });

  it('executes update and audit atomically inside a transaction or joins an existing tx', async () => {
    const auditCreate = vi.fn().mockResolvedValue({});
    const txClient = { auditLog: { create: auditCreate } } as unknown as Db;

    // 1. Existing transaction client (no $transaction property)
    const direct = await machine.executeTransition(txClient, {
      entity: { id: 'd1', status: 'QUEUED' },
      to: 'PENDING_REVIEW',
      actor: SYSTEM_ACTOR,
      organizationId: 'org_default',
      brandId: 'b1',
      applyUpdate: async () => ({ id: 'd1', status: 'PENDING_REVIEW' }),
    });
    expect(direct.status).toBe('PENDING_REVIEW');
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: null,
        actorType: 'system',
        action: 'demo.transitioned',
        entityType: 'Demo',
        entityId: 'd1',
        organizationId: 'org_default',
        brandId: 'b1',
        metadata: { from: 'QUEUED', to: 'PENDING_REVIEW' },
      }),
    });

    // 2. Root client opens $transaction
    const rootDb = {
      $transaction: vi.fn(async (cb: (tx: Db) => Promise<unknown>) => cb(txClient)),
    } as unknown as Db;
    await machine.executeTransition(rootDb, {
      entity: { id: 'd1', status: 'PENDING_REVIEW' },
      to: 'ARCHIVED',
      actor: human,
      action: 'demo.archived',
      reason: 'cleanup',
      applyUpdate: async () => ({ id: 'd1', status: 'ARCHIVED' }),
    });
    expect(
      (rootDb as unknown as { $transaction: ReturnType<typeof vi.fn> }).$transaction,
    ).toHaveBeenCalledTimes(1);
  });
});

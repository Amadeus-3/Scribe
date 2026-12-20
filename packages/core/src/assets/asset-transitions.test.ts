import { describe, expect, it } from 'vitest';
import { AssetStatus, type ArticleStatus } from '@prisma/client';
import { asMcpActor } from '../auth/mcp-actor';
import { systemActorFor } from '../auth/system-actor';
import { articleStateMachine } from '../domain/article-transitions';
import { ASSET_APPROVAL_GRANT, assetStateMachine } from './asset-transitions';

const humanActor = { id: 'usr_1', role: 'EDITOR' as const, organizationId: 'org_1' };
const mcpActor = asMcpActor({ id: 'usr_mcp', role: 'ADMIN', organizationId: 'org_1' });
const SYSTEM_ACTOR = systemActorFor('org_1');

describe('security: state-machine property tests across articles and assets', () => {
  it('never permits system or mcp actors to transition to APPROVED (or article PUBLISHING/PUBLISHED)', () => {
    const restrictedArticleTargets: readonly ArticleStatus[] = [
      'APPROVED',
      'PUBLISHING',
      'PUBLISHED',
    ];
    const restrictedAssetTargets: readonly AssetStatus[] = ['APPROVED'];

    expect(() =>
      articleStateMachine.assertTargetsRestrictedTo(restrictedArticleTargets, 'human'),
    ).not.toThrow();
    expect(() =>
      assetStateMachine.assertTargetsRestrictedTo(restrictedAssetTargets, 'human'),
    ).not.toThrow();

    // Exhaustive check across every starting state with non-human actors
    for (const status of Object.values(AssetStatus)) {
      expect(() =>
        assetStateMachine.assertCanTransition(
          status,
          'APPROVED',
          SYSTEM_ACTOR,
          'ast_1',
          ASSET_APPROVAL_GRANT,
        ),
      ).toThrow();
      expect(() =>
        assetStateMachine.assertCanTransition(
          status,
          'APPROVED',
          mcpActor,
          'ast_1',
          ASSET_APPROVAL_GRANT,
        ),
      ).toThrow();
    }
  });

  it('requires ASSET_APPROVAL_GRANT for human approval and permits system render completion', () => {
    expect(() =>
      assetStateMachine.assertCanTransition('PENDING_REVIEW', 'APPROVED', humanActor, 'ast_1'),
    ).toThrow(/grant/i);

    expect(() =>
      assetStateMachine.assertCanTransition(
        'PENDING_REVIEW',
        'APPROVED',
        humanActor,
        'ast_1',
        ASSET_APPROVAL_GRANT,
      ),
    ).not.toThrow();

    expect(() =>
      assetStateMachine.assertCanTransition('RENDERING', 'PENDING_REVIEW', SYSTEM_ACTOR, 'ast_1'),
    ).not.toThrow();
  });
});

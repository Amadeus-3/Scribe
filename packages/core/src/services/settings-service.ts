import type { PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { recordAudit } from '../audit/audit-log';
import { getSettings, setSetting, type SettingKey, type Settings } from '../domain/settings';
import { UserFacingError } from '../domain/user-facing-error';
import { platformConfig } from '../tenancy/platform';

/** The actor's own organisation's settings. */
export async function getSettingsForActor(db: PrismaClient, actor: Actor): Promise<Settings> {
  const organizationId = actor.organizationId;
  authorize(actor, 'settings.read', { organizationId });
  return getSettings(db, organizationId);
}

export async function updateSetting<K extends SettingKey>(
  db: PrismaClient,
  actor: Actor,
  key: K,
  value: unknown,
): Promise<Settings[K]> {
  const organizationId = actor.organizationId;
  authorize(actor, 'settings.update', { organizationId });
  if (key === 'monthly_budget_usd') assertBudgetWithinCap(organizationId, value);
  return db.$transaction(async (tx) => {
    const saved = await setSetting(tx, key, value, organizationId);
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'settings.updated',
      entityType: 'Setting',
      entityId: key,
      organizationId,
      metadata: { key },
    });
    return saved;
  });
}

/**
 * Workspaces other than the platform's spend the operator's AI keys, so their
 * monthly budget can be lowered but never raised past the per-org cap (and
 * "0 = unlimited" is not theirs to choose). Checked server-side: the form's
 * max attribute is only a hint.
 */
function assertBudgetWithinCap(organizationId: string, value: unknown): void {
  const platform = platformConfig();
  if (organizationId === platform.platformOrganizationId) return;
  const amount = typeof value === 'number' ? value : Number(value);
  const cap = platform.orgMonthlyCapUsd;
  if (!Number.isFinite(amount) || amount <= 0 || amount > cap) {
    throw new UserFacingError(
      `Your workspace can spend between $0.01 and $${cap.toFixed(2)} a month on AI.`,
    );
  }
}

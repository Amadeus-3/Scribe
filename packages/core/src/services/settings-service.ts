import type { PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { recordAudit } from '../audit/audit-log';
import { getSettings, setSetting, type SettingKey, type Settings } from '../domain/settings';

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

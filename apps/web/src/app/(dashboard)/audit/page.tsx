import { auditLogWhere, prisma } from '@scribe/core';
import { requireCan } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { Card, EmptyState, PageHeader } from '@/components/ui';
import { SignatureTab } from '@/components/brand';

export default async function AuditPage() {
  const actor = await requireCan('auditLog.read');
  const { scope } = await getActiveBrandContext(actor);

  const logs = await prisma.auditLog.findMany({
    where: auditLogWhere(scope),
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: { actor: { select: { email: true, name: true } } },
  });

  return (
    <>
      <PageHeader
        eyebrow="Settings"
        lead="Audit"
        title="log"
        description="Every state-changing action, most recent first."
      />
      <Card
        title="Recent activity"
        description="The last 100 state-changing actions recorded in the same transaction as the change."
        padded={false}
      >
        {logs.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="No audit entries yet"
              description="Activity appears here after a site, setting, article, or publish action changes state."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-border text-left font-mono text-[11px] uppercase tracking-[0.06em] text-muted">
                  <th scope="col" className="px-5 py-3 font-medium">
                    When
                  </th>
                  <th scope="col" className="px-3 py-3 font-medium">
                    Actor
                  </th>
                  <th scope="col" className="px-3 py-3 font-medium">
                    Action
                  </th>
                  <th scope="col" className="px-5 py-3 font-medium">
                    Entity
                  </th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => {
                  const actorLabel = log.actor?.email
                    ? log.actorType === 'mcp'
                      ? `${log.actor.email} (MCP)`
                      : log.actor.email
                    : log.actorType === 'system'
                      ? 'system'
                      : 'unknown';
                  const isHumanApproval =
                    log.actorType === 'human' &&
                    (log.action === 'article.approved' || log.action === 'asset.approved');
                  const signer = log.actor?.name ?? log.actor?.email ?? 'human';

                  return (
                    <tr key={log.id} className="border-t border-panel-2">
                      <td className="px-5 py-3 font-mono text-xs text-muted">
                        {log.createdAt.toISOString().replace('T', ' ').slice(0, 19)}
                      </td>
                      <td className="max-w-[240px] truncate px-3 py-3 text-fg-soft">
                        {actorLabel}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-medium text-fg">
                            {log.action}
                          </span>
                          {isHumanApproval ? (
                            <SignatureTab
                              actor={signer}
                              time={log.createdAt.toISOString().slice(11, 16)}
                            />
                          ) : null}
                        </div>
                      </td>
                      <td className="px-5 py-3 font-mono text-xs text-muted">
                        {log.entityType}:{log.entityId.slice(0, 8)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

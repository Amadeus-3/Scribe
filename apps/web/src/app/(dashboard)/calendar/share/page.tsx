import Link from 'next/link';
import {
  can,
  listClientShares,
  listShareCandidates,
  prisma,
  type ClientShareDTO,
  type ShareCandidate,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { longDay } from '@/lib/calendar-days';
import { FORMAT_LABELS } from '@/lib/format-labels';
import {
  createClientShareAction,
  replaceClientShareAction,
  revokeClientShareAction,
} from '@/server/client-share-actions';
import { ActionForm } from '@/components/action-form';
import { InlineActionForm } from '@/components/inline-action-form';
import {
  Badge,
  Card,
  EmptyState,
  Field,
  PageHeader,
  buttonClass,
  inputClass,
} from '@/components/ui';

const day = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'long', year: 'numeric' });

export default async function ClientSharePage() {
  const actor = await requireActor();
  const { brands, activeBrand, scope } = await getActiveBrandContext(actor);
  // A link belongs to one client, so with several the person has to choose first.
  const brand = activeBrand ?? (brands.length === 1 ? (brands[0] ?? null) : null);
  const canManage = can(actor.role, 'clientShare.manage');
  const [shares, candidates] = await Promise.all([
    listClientShares(prisma, actor, scope),
    brand && canManage ? listShareCandidates(prisma, actor, brand.id, scope) : [],
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={brand?.name ?? 'All clients'}
        lead="Client"
        title="approval"
        description="Send your client one private link. They look, approve or ask for changes, without an account."
        actions={
          <Link href="/calendar" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
            Back to calendar
          </Link>
        }
      />

      <div className="grid items-start gap-4 xl:grid-cols-[380px_minmax(0,1fr)]">
        {canManage ? (
          <Card
            title="New link"
            description="Social posts appear here once your team has approved them. Articles appear while they wait for review, because approving one sends it to the site."
          >
            {!brand ? (
              <p className="text-sm text-muted">Choose a client at the top of the page first.</p>
            ) : candidates.length === 0 ? (
              <EmptyState
                title="Nothing ready to share"
                description="Approve a post, or let an article reach your inbox."
              />
            ) : (
              <ActionForm
                action={createClientShareAction}
                submitLabel="Create link"
                pendingLabel="Creating…"
              >
                <input type="hidden" name="brandId" value={brand.id} />
                <Field label="Title your client will see" name="title">
                  <input
                    id="title"
                    name="title"
                    required
                    maxLength={120}
                    placeholder="Your content for January"
                    className={inputClass}
                  />
                </Field>
                <PiecePicker candidates={candidates} />
                <Field label="Link works for" name="expiresInDays">
                  <select
                    id="expiresInDays"
                    name="expiresInDays"
                    defaultValue="30"
                    className={inputClass}
                  >
                    <option value="7">7 days</option>
                    <option value="14">14 days</option>
                    <option value="30">30 days</option>
                    <option value="60">60 days</option>
                  </select>
                </Field>
              </ActionForm>
            )}
          </Card>
        ) : null}

        <Card title={`Links (${shares.length})`}>
          {shares.length === 0 ? (
            <EmptyState
              title="No links yet"
              description="Links you create are listed here with your client's answers."
            />
          ) : (
            <ul className="space-y-4">
              {shares.map((share) => (
                <ShareRow key={share.id} share={share} showBrand={!brand} canManage={canManage} />
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function PiecePicker({ candidates }: { candidates: ShareCandidate[] }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-[13px] font-semibold">Pieces</legend>
      <div className="max-h-80 space-y-1 overflow-y-auto rounded-xl border border-border p-2">
        {candidates.map((piece) => (
          <label
            key={`${piece.type}:${piece.id}`}
            className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-panel-2"
          >
            <input
              type="checkbox"
              name={piece.type}
              value={piece.id}
              // An article has not been signed off by the team yet, so sharing
              // one is always a deliberate tick.
              defaultChecked={piece.type === 'asset'}
            />
            <span className="min-w-0">
              <span className="block truncate text-fg">{piece.title}</span>
              <span className="block text-xs text-muted">
                {FORMAT_LABELS[piece.format]}
                {piece.date ? ` · ${longDay(piece.date)}` : ' · no date'}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function ShareRow({
  share,
  showBrand,
  canManage,
}: {
  share: ClientShareDTO;
  showBrand: boolean;
  canManage: boolean;
}) {
  const approved = share.pieces.filter((piece) => piece.answer?.decision === 'APPROVED').length;
  return (
    <li className="rounded-xl border border-border bg-bg p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold text-fg">{share.title}</h3>
          <p className="mt-0.5 text-xs text-muted">
            {showBrand ? `${share.brandName} · ` : ''}
            {approved} of {share.pieces.length} approved
            {share.state === 'open' ? ` · works until ${day.format(share.expiresAt)}` : ''}
          </p>
        </div>
        <Badge tone={share.state === 'open' ? 'ok' : 'retired'}>
          {share.state === 'open' ? 'active' : share.state === 'off' ? 'turned off' : 'expired'}
        </Badge>
      </div>

      <ul className="mt-3 divide-y divide-border border-t border-border text-sm">
        {share.pieces.map((piece) => (
          <li key={piece.itemId} className="py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Link href={piece.href} className="min-w-0 font-medium text-fg hover:text-accent">
                {piece.title}
                <span className="ml-2 text-xs font-normal text-muted">
                  {FORMAT_LABELS[piece.format]}
                </span>
              </Link>
              {!piece.visible ? (
                <Badge tone="muted">being updated</Badge>
              ) : piece.answer === null ? (
                <Badge tone="muted">no answer yet</Badge>
              ) : piece.answer.decision === 'APPROVED' ? (
                <Badge tone="ok">approved by {piece.answer.clientName}</Badge>
              ) : (
                <Badge tone="warn">changes asked by {piece.answer.clientName}</Badge>
              )}
            </div>
            {piece.visible && piece.answer?.comment ? (
              <p dir="auto" className="mt-1 whitespace-pre-wrap break-words text-muted">
                {piece.answer.comment}
              </p>
            ) : null}
          </li>
        ))}
      </ul>

      {canManage ? (
        <div className="mt-3 flex flex-wrap gap-3 border-t border-border pt-3">
          <InlineActionForm
            action={replaceClientShareAction.bind(null, share.id)}
            submitLabel="Get a new link"
          />
          {share.state === 'open' ? (
            <InlineActionForm
              action={revokeClientShareAction.bind(null, share.id)}
              submitLabel="Turn off"
              submitVariant="danger"
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

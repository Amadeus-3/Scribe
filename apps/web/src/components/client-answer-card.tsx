import type { PieceAnswer } from '@scribe/core';
import type { FormState } from '@/server/form-state';
import { ActionForm } from '@/components/action-form';
import { Badge, Card } from '@/components/ui';

/** What the client said about the version on screen. */
export function ClientAnswerCard({
  answer,
  applyAction,
}: {
  answer: PieceAnswer;
  /** Rewrites the piece with the client's comment. Omit where that is manual. */
  applyAction?: (prev: FormState, formData: FormData) => Promise<FormState>;
}) {
  const wantsChanges = answer.decision === 'CHANGES_REQUESTED';
  return (
    <Card title="Client feedback">
      <div className="space-y-3 text-sm">
        <Badge tone={wantsChanges ? 'warn' : 'ok'}>
          {wantsChanges ? 'changes asked' : 'approved'} by {answer.clientName}
        </Badge>
        {answer.comment ? (
          <p dir="auto" className="whitespace-pre-wrap break-words text-fg-soft">
            {answer.comment}
          </p>
        ) : null}
        {wantsChanges && applyAction ? (
          <ActionForm
            action={applyAction}
            submitLabel="Rewrite with this feedback"
            pendingLabel="Starting…"
            submitVariant="secondary"
          >
            <p className="text-xs text-muted">
              Or edit it yourself below. Your client sees the new version after you approve it.
            </p>
          </ActionForm>
        ) : null}
      </div>
    </Card>
  );
}

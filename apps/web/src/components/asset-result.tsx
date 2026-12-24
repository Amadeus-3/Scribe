import { isStuckGenerating, type AssetDetailDTO } from '@scribe/core';
import type { FormState } from '@/server/form-state';
import { ActionForm } from '@/components/action-form';
import { AutoRefresh } from '@/components/auto-refresh';
import { Card } from '@/components/ui';
import { Spinner } from '@/components/brand';

const WORKING: Partial<Record<AssetDetailDTO['status'], string>> = {
  QUEUED: 'Waiting to start.',
  GENERATING: 'Writing the content…',
  RENDERING: 'Drawing the final files…',
};

const RESTART_LABEL: Partial<Record<AssetDetailDTO['status'], string>> = {
  PLANNED: 'Write it now',
  QUEUED: 'Start now',
  RENDERING: 'Draw again',
  GENERATION_FAILED: 'Try again',
  RENDER_FAILED: 'Draw again',
  CHANGES_REQUESTED: 'Rewrite with this feedback',
  REJECTED: 'Write a new version',
};

/**
 * The finished files of the current version, exactly as they will be exported,
 * plus what is happening or went wrong while there are none.
 */
export function AssetResult({
  asset,
  canEdit,
  restartAction,
}: {
  asset: AssetDetailDTO;
  canEdit: boolean;
  restartAction: (prev: FormState, formData: FormData) => Promise<FormState>;
}) {
  const outputs = asset.outputs.filter((output) => output.version === asset.currentVersion);
  const video = outputs.find((output) => output.role === 'final_video');
  const cover = outputs.find((output) => output.role === 'cover');
  const subtitles = outputs.find((output) => output.role === 'subtitles_vtt');
  const stills = video ? [] : outputs.filter((o) => o.role === 'slide' || o.role === 'cover');
  const stuck = isStuckGenerating(asset);
  const working = stuck
    ? 'This is taking much longer than usual. You can start it again.'
    : asset.status === 'RENDERING' && asset.kind === 'REEL'
      ? 'Making the video… If it has moving clips, this can take up to about 10 minutes.'
      : WORKING[asset.status];
  const restartLabel = stuck ? 'Start again' : RESTART_LABEL[asset.status];

  return (
    <Card title="Final result" description="These are the exact files in the download.">
      {working ? <AutoRefresh /> : null}
      <div className="space-y-4">
        {working ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted">
            <Spinner size={14} />
            <span>{working}</span>
          </p>
        ) : null}
        {asset.renderError ? (
          <p
            role="alert"
            className="rounded-[4px] border border-danger bg-danger/8 px-3 py-2 text-[13px] text-fg"
          >
            {asset.renderError}
          </p>
        ) : null}

        {video ? (
          <video
            controls
            playsInline
            preload="metadata"
            poster={cover ? `/api/media/${cover.mediaFileId}` : undefined}
            className="mx-auto max-h-[560px] rounded-[4px] border border-border"
            aria-label={asset.title}
          >
            <source src={`/api/media/${video.mediaFileId}`} type="video/mp4" />
            {subtitles ? (
              <track
                kind="captions"
                src={`/api/media/${subtitles.mediaFileId}`}
                srcLang={asset.language}
                label="Captions"
              />
            ) : null}
          </video>
        ) : null}

        {stills.length > 0 ? (
          <ol className="flex gap-3 overflow-x-auto pb-2" aria-label="Finished images">
            {stills.map((still) => (
              <li key={still.id} className="shrink-0">
                <a href={`/api/media/${still.mediaFileId}`} target="_blank" rel="noreferrer">
                  <img
                    src={`/api/media/${still.mediaFileId}`}
                    alt={`${asset.title}, image ${still.index + 1} of ${stills.length}`}
                    className="h-auto max-h-72 w-auto max-w-[80vw] rounded-[4px] border border-border"
                  />
                </a>
              </li>
            ))}
          </ol>
        ) : null}

        {!working && outputs.length === 0 && !asset.renderError ? (
          <p className="text-sm text-muted">
            {asset.status === 'PLANNED'
              ? 'This is an idea on your calendar. Nothing has been written yet.'
              : 'No files for this version yet.'}
          </p>
        ) : null}

        {canEdit && restartLabel ? (
          <ActionForm
            action={restartAction}
            submitLabel={restartLabel}
            pendingLabel="Starting…"
            submitVariant="secondary"
          >
            <></>
          </ActionForm>
        ) : null}
      </div>
    </Card>
  );
}

import {
  MAX_UPLOAD_BYTES,
  can,
  listBrandMediaFiles,
  prisma,
  scopeFor,
  type MediaFileDTO,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { Badge, Card, EmptyState, Field, PageHeader, inputClass } from '@/components/ui';
import { ActionForm } from '@/components/action-form';
import { FileInput } from '@/components/file-input';
import { InlineActionForm } from '@/components/inline-action-form';
import { deleteMediaAssetFileAction, uploadMediaAssetFileAction } from '@/server/actions';

const SOURCE_LABELS: Partial<Record<MediaFileDTO['source'], string>> = {
  UPLOAD: 'Uploaded',
  GENERATED: 'Made by AI',
};

export default async function MediaLibraryPage() {
  const actor = await requireActor();
  const { brands, activeBrand, scope } = await getActiveBrandContext(actor);
  const allFiles: MediaFileDTO[] = activeBrand
    ? await listBrandMediaFiles(prisma, actor, activeBrand.id, {}, scope)
    : (
        await Promise.all(
          brands.map((b) => listBrandMediaFiles(prisma, actor, b.id, {}, scopeFor(actor, b.id))),
        )
      ).flat();
  // Finished files live on their asset's page, and voice tracks are only parts of
  // a reel. Neither can be picked for new content, so they would be noise here.
  const files = allFiles.filter(
    (file) => file.source !== 'RENDERED' && !file.tags.includes('voiceover'),
  );
  const canUpload = can(actor.role, 'media.upload');
  const canDelete = can(actor.role, 'media.delete');

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Content"
        lead="Media"
        title="library"
        description={
          activeBrand
            ? `Pictures and files the AI can use for ${activeBrand.name}.`
            : 'Pictures and files the AI can use, for all your brands.'
        }
      />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card title={`Files (${files.length})`} description="Only your team can open these.">
          {files.length === 0 ? (
            <EmptyState
              title="No files yet"
              description="Upload photos and other files with the form on this page."
            />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {files.map((file) => {
                const isImage = file.mimeType.startsWith('image/');
                return (
                  <div
                    key={file.id}
                    className="flex flex-col justify-between rounded-xl border border-border bg-bg p-3 text-xs"
                  >
                    <div>
                      {isImage ? (
                        <div className="mb-2 aspect-video overflow-hidden rounded-lg border border-border bg-panel-2">
                          <img
                            src={`/api/media/${file.id}`}
                            alt={file.description ?? file.id}
                            className="h-full w-full object-cover"
                          />
                        </div>
                      ) : (
                        <div className="mb-2 flex aspect-video items-center justify-center rounded border border-border/60 bg-panel-2 text-muted">
                          {file.mimeType}
                        </div>
                      )}
                      <div className="truncate font-medium text-fg">
                        {file.description ?? file.storageKey.split('/').pop()}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Badge tone="muted">{SOURCE_LABELS[file.source] ?? file.source}</Badge>
                        {file.width && file.height ? (
                          <Badge tone="muted">
                            {file.width} × {file.height}
                          </Badge>
                        ) : null}
                        <Badge tone="muted">{Math.max(1, Math.round(file.bytes / 1024))} KB</Badge>
                      </div>
                      {file.tags.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {file.tags.map((tag) => (
                            <Badge key={tag} tone="default">
                              {tag}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    {canDelete ? (
                      <div className="mt-3 border-t border-border pt-2">
                        <InlineActionForm
                          action={deleteMediaAssetFileAction.bind(null, file.id)}
                          submitLabel="Delete"
                          submitVariant="danger"
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <Card
          title="Upload a file"
          description="We remove hidden details such as where a photo was taken."
        >
          {canUpload ? (
            <ActionForm action={uploadMediaAssetFileAction} submitLabel="Upload to library">
              <Field label="Brand" name="brandId">
                {/* The key makes it follow the brand picked in the menu; without it a
                    file could go to the brand that was open before. */}
                <select
                  key={activeBrand?.id ?? 'all'}
                  id="brandId"
                  name="brandId"
                  required
                  defaultValue={activeBrand?.id ?? brands[0]?.id ?? ''}
                  className={inputClass}
                >
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                label="File"
                name="file"
                hint="JPEG, PNG, WebP, GIF, SVG, PDF, MP3, WAV or MP4. Up to 20 MB, or 2 MB for an SVG."
              >
                <FileInput
                  name="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/svg+xml,application/pdf,audio/mpeg,audio/wav,video/mp4"
                  maxBytes={MAX_UPLOAD_BYTES}
                  required
                />
              </Field>
              <Field
                label="Description"
                name="description"
                hint="What it shows. The AI chooses pictures by this text."
              >
                <input
                  id="description"
                  name="description"
                  placeholder="Product hero shot on neutral backdrop"
                  className={inputClass}
                />
              </Field>
              <Field label="Tags (separated by commas)" name="tags">
                <input
                  id="tags"
                  name="tags"
                  placeholder="product, team, office"
                  className={inputClass}
                />
              </Field>
            </ActionForm>
          ) : (
            <p className="text-xs text-muted">Only Editors and Admins can upload media.</p>
          )}
        </Card>
      </div>
    </div>
  );
}

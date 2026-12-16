import { can, listBrandMediaFiles, prisma, type MediaFileDTO } from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { Badge, Card, EmptyState, Field, PageHeader, inputClass } from '@/components/ui';
import { ActionForm } from '@/components/action-form';
import { InlineActionForm } from '@/components/inline-action-form';
import { deleteMediaAssetFileAction, uploadMediaAssetFileAction } from '@/server/actions';

export default async function MediaLibraryPage() {
  const actor = await requireActor();
  const { brands, activeBrand, scope } = await getActiveBrandContext(actor);
  const allFiles: MediaFileDTO[] = activeBrand
    ? await listBrandMediaFiles(prisma, actor, activeBrand.id, {}, scope)
    : (
        await Promise.all(
          brands.map((b) =>
            listBrandMediaFiles(
              prisma,
              actor,
              b.id,
              {},
              {
                organizationId: b.organizationId,
                brandId: b.id,
              },
            ),
          ),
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
        eyebrow="Create · Media"
        title="Media Library"
        description={
          activeBrand
            ? `Brand-scoped uploads, generated image pool assets, and renders for ${activeBrand.name}.`
            : 'Uploads, generated pool masters, and rendered deliverables across accessible brands.'
        }
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <Card
          title={`Files (${files.length})`}
          description="Served via authenticated presigned or byte-range proxy routes."
        >
          {files.length === 0 ? (
            <EmptyState
              title="No media files yet"
              description="Upload brand logos, photography, or audio assets using the panel on the right."
            />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {files.map((file) => {
                const isImage = file.mimeType.startsWith('image/');
                return (
                  <div
                    key={file.id}
                    className="flex flex-col justify-between rounded-[4px] border border-border bg-bg p-3 text-xs"
                  >
                    <div>
                      {isImage ? (
                        <div className="mb-2 aspect-video overflow-hidden rounded-[3px] border border-border bg-panel-2">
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
                        <Badge tone="muted">{file.source}</Badge>
                        {file.width && file.height ? (
                          <Badge tone="muted">
                            {file.width}x{file.height}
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
          title="Upload Media"
          description="Magic-byte checked; EXIF/GPS stripped via sharp; SVGs sanitized and rasterized."
        >
          {canUpload ? (
            <ActionForm action={uploadMediaAssetFileAction} submitLabel="Upload to library">
              <Field label="Brand" name="brandId">
                <select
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
              <Field label="File" name="file">
                <input id="file" name="file" type="file" required className={inputClass} />
              </Field>
              <Field label="Description" name="description">
                <input
                  id="description"
                  name="description"
                  placeholder="Product hero shot on neutral backdrop"
                  className={inputClass}
                />
              </Field>
              <Field label="Tags (comma-separated)" name="tags">
                <input
                  id="tags"
                  name="tags"
                  placeholder="product, logo, team"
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

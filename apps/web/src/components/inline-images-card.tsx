import type { ArticleImageDTO } from '@scribe/core';
import { Card, Field, Badge, Disclosure, inputClass } from './ui';
import { ActionForm } from './action-form';
import { articleImageUrl } from '@/lib/article-image-url';
import {
  generateArticleInlineImageAction,
  uploadArticleInlineImageAction,
  suggestInlineImagesAction,
} from '@/server/actions';

/**
 * Lists the in-body (supporting) images the drafter suggested for an article —
 * each with its placement, alt text, aspect ratio, and prompt — and lets an
 * editor generate or upload each one. The reviewer places the finished image
 * under the noted heading when publishing.
 */
export function InlineImagesCard({
  articleId,
  images,
  canEdit,
}: {
  articleId: string;
  images: ArticleImageDTO[];
  canEdit: boolean;
}) {
  return (
    <Card
      title="In-body images"
      description="Visuals the draft asked for, each tied to a section."
    >
      {images.length === 0 ? (
        <div className="grid gap-3">
          <p className="text-[13px] leading-5 text-muted">
            No in-body images yet. Longer articles often benefit from a chart, flowchart, or
            comparison visual.
          </p>
          {canEdit ? (
            <ActionForm
              action={suggestInlineImagesAction}
              submitLabel="Suggest in-body images"
              pendingLabel="Suggesting…"
              submitVariant="secondary"
            >
              <input type="hidden" name="id" value={articleId} />
            </ActionForm>
          ) : null}
        </div>
      ) : (
        <div className="grid gap-3">
          {images.map((image, index) => {
            const src = articleImageUrl(articleId, image.dataBase64, image.id);
            const fileInputId = `inline-image-file-${image.id}`;
            return (
              <div
                key={image.id}
                className="grid gap-3 rounded-[4px] border border-border bg-bg p-3"
              >
                <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3">
                  {src ? (
                    <img
                      src={src}
                      alt={image.alt ?? `In-body image ${index + 1}`}
                      loading="lazy"
                      className="aspect-[4/3] w-24 rounded-[3px] bg-panel-2 object-cover"
                    />
                  ) : (
                    <div className="flex aspect-[4/3] w-24 items-center justify-center rounded-[3px] bg-panel-2 font-mono text-[11px] text-muted">
                      Image {index + 1}
                    </div>
                  )}
                  <div className="grid content-start gap-1 text-xs leading-5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-mono text-[11px] text-accent">
                        {image.placement ? `under "${image.placement}"` : `slot ${index + 1}`}
                        {image.aspectRatio ? ` · ${image.aspectRatio}` : ''}
                      </span>
                      <Badge tone={src ? 'ok' : 'warn'}>{src ? 'added' : 'needed'}</Badge>
                    </div>
                    {image.alt ? (
                      <span className="text-fg-soft">Alt text: {image.alt}</span>
                    ) : null}
                  </div>
                </div>

                <Disclosure summary="Image prompt">
                  <p className="whitespace-pre-wrap text-[13px] leading-5 text-fg-soft">
                    {image.prompt}
                  </p>
                </Disclosure>

                {canEdit ? (
                  <div className="grid gap-2.5 border-t border-border pt-2.5">
                    <ActionForm
                      action={generateArticleInlineImageAction}
                      submitLabel="Generate with AI"
                      pendingLabel="Generating…"
                      submitVariant="primary"
                    >
                      <input type="hidden" name="articleId" value={articleId} />
                      <input type="hidden" name="imageId" value={image.id} />
                    </ActionForm>
                    <Disclosure summary={src ? 'Replace image file' : 'Upload image'}>
                      <ActionForm
                        action={uploadArticleInlineImageAction}
                        submitLabel={src ? 'Replace image' : 'Upload image'}
                        pendingLabel="Uploading…"
                        submitVariant="secondary"
                      >
                        <input type="hidden" name="articleId" value={articleId} />
                        <input type="hidden" name="imageId" value={image.id} />
                        <Field
                          label="Image file"
                          name={fileInputId}
                          hint="JPEG, PNG, WebP, AVIF, or GIF. Max 5 MB."
                        >
                          <input
                            id={fileInputId}
                            name="imageFile"
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
                            required
                            className={inputClass}
                          />
                        </Field>
                      </ActionForm>
                    </Disclosure>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

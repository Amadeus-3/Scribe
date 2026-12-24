'use client';

import { useActionState, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  fitTextSlot,
  getCanvasDimensions,
  getTemplate,
  listTemplates,
  specItemToRenderData,
  type AspectRatio,
  type ColorSchemeName,
  type TemplateBrandKit,
  type TemplateKind,
  type TemplateRenderData,
} from '@scribe/templates';
import type { FormState } from '@/server/form-state';
import {
  cleanStudioSpec,
  findStudioProblem,
  readField,
  studioFields,
  studioItemName,
  studioItems,
  withStudioItem,
  writeField,
  type StudioField,
} from '@/lib/studio-fields';
import { submitKeepingInput } from '@/lib/submit-keeping-input';
import { FitCanvas } from '@/components/fit-canvas';
import { buttonClass, inputClass } from '@/components/ui';
import { CrossMark, Spinner } from '@/components/brand';

type CopyMap = Record<
  string,
  {
    caption: string;
    hashtags: string[];
    firstComment?: string;
    altText?: string;
    title?: string;
    description?: string;
  }
>;

interface Props {
  assetId: string;
  kind: TemplateKind;
  initialTitle: string;
  initialTemplateId: string;
  aspectRatio: AspectRatio;
  language: string;
  platforms: Array<{ id: string; label: string }>;
  brandKit: TemplateBrandKit;
  initialSpec: Record<string, unknown>;
  initialCopy: CopyMap;
  canEdit: boolean;
  /** The finished files, once approved. Empty while there is nothing to post yet. */
  shareFiles: Array<{ url: string; name: string }>;
  saveAction: (prev: FormState, formData: FormData) => Promise<FormState>;
}

const initialFormState: FormState = { ok: false };

export function AssetStudio({
  assetId,
  kind,
  initialTitle,
  initialTemplateId,
  aspectRatio,
  language,
  platforms,
  brandKit,
  initialSpec,
  initialCopy,
  canEdit,
  shareFiles,
  saveAction,
}: Props) {
  const [spec, setSpec] = useState<Record<string, unknown>>(initialSpec);
  const [copy, setCopy] = useState<CopyMap>(initialCopy);
  const [title, setTitle] = useState(initialTitle);
  const compatibleTemplates = useMemo(() => {
    const all = listTemplates({ kind, language });
    // The other designs would print the myth with nothing to say it is false.
    return initialSpec.layout === 'myth_vs_fact'
      ? all.filter((t) => t.layouts.includes('myth_vs_fact'))
      : all;
  }, [kind, language, initialSpec.layout]);
  const [templateId, setTemplateId] = useState(
    compatibleTemplates.some((t) => t.id === initialTemplateId)
      ? initialTemplateId
      : (compatibleTemplates[0]?.id ?? initialTemplateId),
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [showSafeZones, setShowSafeZones] = useState(false);
  const [activeProfile, setActiveProfile] = useState(platforms[0]?.id ?? 'instagram_feed');
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [state, formAction, pending] = useActionState(saveAction, initialFormState);

  const tpl = getTemplate(templateId) ?? listTemplates({ kind })[0];

  const colorScheme =
    spec.colorScheme === 'dark' || spec.colorScheme === 'brand'
      ? (spec.colorScheme as ColorSchemeName)
      : ('light' as const);

  const dims = getCanvasDimensions(aspectRatio);
  // Tall formats are kept short enough to see whole.
  const previewWidth = Math.round(dims.width * Math.min(340 / dims.width, 460 / dims.height));

  // `spec` holds the text exactly as typed; `cleanSpec` is what is drawn and saved.
  const cleanSpec = useMemo(() => cleanStudioSpec(kind, spec), [kind, spec]);
  const items = useMemo(() => studioItems(kind, spec), [kind, spec]);
  const clampedIdx = Math.max(0, Math.min(activeIndex, items.length - 1));
  const currentItem = items[clampedIdx] ?? {};
  const fields = studioFields(kind, templateId, currentItem);

  const renderData: TemplateRenderData = useMemo(() => {
    const item = studioItems(kind, cleanSpec)[clampedIdx] ?? {};
    return {
      ...specItemToRenderData(
        item,
        { index: clampedIdx, count: items.length },
        (mediaFileId) => `/api/media/${mediaFileId}`,
      ),
      showSafeZones,
      captionWords:
        typeof item.voiceover === 'string'
          ? item.voiceover
              .split(/\s+/)
              .filter(Boolean)
              .slice(0, 5)
              .map((word, i) => ({ word, active: i === 1 }))
          : undefined,
    };
  }, [kind, cleanSpec, clampedIdx, items.length, showSafeZones]);

  const mainText =
    renderData.layout === 'quote'
      ? (renderData.quote ?? renderData.headline)
      : (renderData.headline ?? renderData.quote);
  const mainSlot = tpl?.slots.headline ?? tpl?.slots.onScreenText;
  const mainTextTooLong = mainSlot ? fitTextSlot(mainText ?? '', mainSlot).overflow : false;

  const editField = (field: StudioField, value: string) => {
    setProblem(null);
    setSpec((prev) => {
      const item = studioItems(kind, prev)[clampedIdx] ?? {};
      return withStudioItem(kind, prev, clampedIdx, writeField(item, field, value));
    });
  };

  const checkAndSave = (event: FormEvent<HTMLFormElement>) => {
    // The server would refuse these. Say which slide and field, and go there.
    const found = findStudioProblem(kind, templateId, spec);
    setProblem(found?.message ?? null);
    if (found) {
      event.preventDefault();
      setActiveIndex(found.index);
      return;
    }
    submitKeepingInput(formAction)(event);
  };

  const currentCopy = copy[activeProfile] ?? { caption: '', hashtags: [] };
  const updateProfileCopy = (patch: Partial<CopyMap[string]>) => {
    setCopy((prev) => ({
      ...prev,
      [activeProfile]: {
        ...(prev[activeProfile] ?? { caption: '', hashtags: [] }),
        ...patch,
      },
    }));
  };

  const activeLabel = platforms.find((p) => p.id === activeProfile)?.label ?? activeProfile;
  const captionText = [currentCopy.caption, currentCopy.hashtags.filter(Boolean).join(' ')]
    .filter(Boolean)
    .join('\n\n');

  const handleCopyText = async () => {
    try {
      await navigator.clipboard.writeText(captionText);
      setNotice(`Copied the caption for ${activeLabel}.`);
    } catch {
      setNotice('Your browser did not allow copying. Select the caption and copy it yourself.');
    }
  };

  const savedCopy = Object.fromEntries(
    Object.entries(copy).map(([id, entry]) => [
      id,
      { ...entry, hashtags: entry.hashtags.filter(Boolean) },
    ]),
  );

  const Component = tpl?.component;

  return (
    <div className="grid gap-5 xl:grid-cols-[380px_1fr]">
      <div className="min-w-0 space-y-3.5 rounded-[4px] border border-border bg-panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-accent">
            Preview{items.length > 1 ? ` (${clampedIdx + 1} of ${items.length})` : ''}
          </span>
          {kind === 'STORY' || kind === 'REEL' ? (
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-muted">
              <input
                type="checkbox"
                checked={showSafeZones}
                onChange={(e) => setShowSafeZones(e.target.checked)}
                className="size-4 rounded-[3px] border-border-field accent-[#7CC8F0]"
              />
              <span>Show what the app’s buttons cover</span>
            </label>
          ) : null}
        </div>

        <div
          className="mx-auto w-full overflow-hidden rounded-[3px] border border-border bg-panel-2"
          style={{ maxWidth: previewWidth }}
        >
          {Component ? (
            <FitCanvas width={dims.width} height={dims.height}>
              <Component
                brand={brandKit}
                scheme={colorScheme}
                aspectRatio={aspectRatio}
                language={language}
                data={renderData}
              />
            </FitCanvas>
          ) : null}
        </div>

        {items.length > 1 ? (
          <div className="flex flex-wrap justify-center gap-1.5">
            {items.map((_, idx) => {
              const active = idx === clampedIdx;
              return (
                <button
                  key={idx}
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  aria-label={studioItemName(kind, idx)}
                  onClick={() => setActiveIndex(idx)}
                  className={`min-h-11 min-w-11 cursor-pointer rounded-[4px] border px-3 font-mono text-xs ${
                    active
                      ? 'border-paper bg-paper font-bold text-ink-950'
                      : 'border-border-field bg-transparent text-fg-soft hover:bg-panel-2 hover:text-fg'
                  }`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
        ) : null}

        {mainTextTooLong ? (
          <div
            role="status"
            className="rounded-[4px] border border-warn bg-warn/12 px-3 py-2 text-xs text-warn"
          >
            The main text is too long for this design and may be cut off. Shorten it.
          </div>
        ) : null}
      </div>

      <form
        action={formAction}
        onSubmit={checkAndSave}
        className="min-w-0 space-y-5 rounded-[4px] border border-border bg-panel p-5"
      >
        <input type="hidden" name="specJson" value={JSON.stringify(cleanSpec)} />
        <input type="hidden" name="copyJson" value={JSON.stringify(savedCopy)} />

        <div className="grid gap-3.5 sm:grid-cols-3">
          <div>
            <label htmlFor="asset-title" className="mb-1.5 block text-[13px] font-semibold text-fg">
              Title
            </label>
            <input
              id="asset-title"
              name="title"
              value={title}
              disabled={!canEdit}
              onChange={(e) => setTitle(e.target.value)}
              className={inputClass}
            />
          </div>
          <div>
            <label
              htmlFor="asset-template"
              className="mb-1.5 block text-[13px] font-semibold text-fg"
            >
              Design
            </label>
            <select
              id="asset-template"
              name="templateId"
              value={templateId}
              disabled={!canEdit}
              onChange={(e) => setTemplateId(e.target.value)}
              className={inputClass}
            >
              {compatibleTemplates.map((t) => (
                <option key={t.id} value={t.id} className="bg-panel text-fg">
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="asset-scheme"
              className="mb-1.5 block text-[13px] font-semibold text-fg"
            >
              Colors
            </label>
            <select
              id="asset-scheme"
              value={colorScheme}
              disabled={!canEdit}
              onChange={(e) => setSpec((prev) => ({ ...prev, colorScheme: e.target.value }))}
              className={inputClass}
            >
              <option value="light" className="bg-panel text-fg">
                Light
              </option>
              <option value="dark" className="bg-panel text-fg">
                Dark
              </option>
              <option value="brand" className="bg-panel text-fg">
                Brand color
              </option>
            </select>
          </div>
        </div>

        <div className="space-y-3.5 rounded-[4px] border border-border bg-bg p-4">
          <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-accent">
            {items.length > 1 ? `${studioItemName(kind, clampedIdx)} text` : 'Text'}
          </div>
          {fields.map((field) => (
            <StudioInput
              key={`${clampedIdx}-${field.path.join('-')}`}
              id={`studio-${clampedIdx}-${field.path.join('-')}`}
              field={field}
              value={readField(currentItem, field)}
              disabled={!canEdit}
              onChange={(value) => editField(field, value)}
            />
          ))}
        </div>

        <div className="space-y-3.5 rounded-[4px] border border-border bg-bg p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {platforms.map(({ id, label }) => {
                const active = activeProfile === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActiveProfile(id)}
                    className={`min-h-11 cursor-pointer rounded-[4px] border px-3 text-xs ${
                      active
                        ? 'border-accent bg-accent/10 font-semibold text-accent'
                        : 'border-border-field text-fg-soft hover:text-fg'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopyText}
                className={buttonClass({ variant: 'secondary', size: 'sm' })}
              >
                Copy caption
              </button>
              {shareFiles.length > 0 ? (
                <ShareButton
                  files={shareFiles}
                  title={title}
                  text={captionText}
                  downloadHref={`/api/assets/${assetId}/export`}
                />
              ) : null}
            </div>
          </div>
          {notice ? (
            <div role="status" className="text-xs text-accent">
              {notice}
            </div>
          ) : null}

          <div>
            <label
              htmlFor="asset-caption"
              className="mb-1.5 flex items-center justify-between text-[13px] font-semibold text-fg"
            >
              <span>Caption</span>
              <span className="font-mono text-[11px] font-normal text-muted">
                {currentCopy.caption.length} characters
              </span>
            </label>
            <textarea
              id="asset-caption"
              rows={3}
              disabled={!canEdit}
              value={currentCopy.caption}
              onChange={(e) => updateProfileCopy({ caption: e.target.value })}
              className={inputClass}
            />
          </div>
          <div>
            <label
              htmlFor="asset-hashtags"
              className="mb-1.5 block text-[13px] font-semibold text-fg"
            >
              Hashtags, separated by spaces
            </label>
            <input
              id="asset-hashtags"
              disabled={!canEdit}
              value={currentCopy.hashtags.join(' ')}
              onChange={(e) =>
                updateProfileCopy({
                  // The empty entry after a space is kept while typing, or the space
                  // would vanish. It is not saved.
                  hashtags: e.target.value.split(/[\s,]+/),
                })
              }
              className={inputClass}
            />
          </div>
        </div>

        {canEdit ? (
          <div className="flex flex-wrap items-center gap-3">
            <input
              name="note"
              aria-label="What did you change? (optional)"
              placeholder="What did you change? (optional)"
              className={`${inputClass} max-w-xs`}
            />
            <button
              type="submit"
              disabled={pending}
              aria-busy={pending}
              className={buttonClass({ variant: 'primary' })}
            >
              {pending ? <Spinner size={14} /> : null}
              <span>{pending ? 'Saving…' : 'Save and draw new files'}</span>
            </button>
            {problem || state.error ? (
              <span role="alert" className="inline-flex items-center gap-1.5 text-xs text-danger">
                <CrossMark size={9} color="#FF6B57" />
                <span>{problem ?? state.error}</span>
              </span>
            ) : null}
            {state.ok && state.message ? (
              <span role="status" className="text-xs text-accent">
                {state.message}
              </span>
            ) : null}
          </div>
        ) : null}
      </form>
    </div>
  );
}

function StudioInput({
  id,
  field,
  value,
  disabled,
  onChange,
}: {
  id: string;
  field: StudioField;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const hintId = field.hint ? `${id}-hint` : undefined;
  const shared = {
    id,
    value,
    disabled,
    maxLength: field.maxLength,
    'aria-required': field.required,
    'aria-describedby': hintId,
    className: inputClass,
    // Follows the text, so Arabic can be typed from the right.
    dir: 'auto',
  };
  const multiline = field.input === 'text' || field.input === 'lines';

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-semibold text-fg">
        {field.label}
      </label>
      {multiline ? (
        <textarea
          {...shared}
          rows={field.input === 'lines' ? 4 : 3}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          {...shared}
          inputMode={field.input === 'number' ? 'decimal' : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {field.hint ? (
        <p id={hintId} className="mt-1 text-xs text-muted">
          {field.hint}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Hands the finished files to the phone's share sheet. A link would be useless to
 * whoever receives it: everything here needs a sign-in.
 */
function ShareButton({
  files,
  title,
  text,
  downloadHref,
}: {
  files: Array<{ url: string; name: string }>;
  title: string;
  text: string;
  downloadHref: string;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // Browsers only open the share sheet shortly after a press. If loading a video
  // took too long, the next press finds the files here and opens it at once.
  const loaded = useRef<File[] | null>(null);

  const share = async () => {
    setBusy(true);
    setMessage(null);
    try {
      loaded.current ??= await Promise.all(
        files.map(async ({ url, name }) => {
          const response = await fetch(url);
          if (!response.ok) throw new Error('The file could not be loaded.');
          const blob = await response.blob();
          return new File([blob], name, { type: blob.type });
        }),
      );
      const data = { files: loaded.current, title, text };
      if (!navigator.canShare?.(data)) {
        setMessage('This browser cannot share files.');
        return;
      }
      await navigator.share(data);
    } catch (e) {
      const name = e instanceof DOMException ? e.name : '';
      // The person closed the share sheet.
      if (name === 'AbortError') return;
      setMessage(
        name === 'NotAllowedError' && loaded.current
          ? 'The files are ready. Press Share again.'
          : 'The files could not be shared.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={share}
        disabled={busy}
        aria-busy={busy}
        className={buttonClass({ variant: 'secondary', size: 'sm' })}
      >
        {busy ? <Spinner size={14} /> : null}
        <span>{busy ? 'Preparing…' : 'Share'}</span>
      </button>
      {message ? (
        <span role="status" className="text-xs text-fg-soft">
          {message}{' '}
          <a href={downloadHref} className="text-accent underline">
            Download instead
          </a>
        </span>
      ) : null}
    </>
  );
}

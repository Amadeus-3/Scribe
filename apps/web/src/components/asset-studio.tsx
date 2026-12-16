'use client';

import { useActionState, useMemo, useState } from 'react';
import {
  fitTextSlot,
  getCanvasDimensions,
  getTemplate,
  listTemplates,
  type AspectRatio,
  type ColorSchemeName,
  type TemplateBrandKit,
  type TemplateKind,
  type TemplateRenderData,
} from '@scribe/templates';
import type { FormState } from '@/server/form-state';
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
  formatProfiles: string[];
  brandKit: TemplateBrandKit;
  initialSpec: Record<string, unknown>;
  initialCopy: CopyMap;
  canEdit: boolean;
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
  formatProfiles,
  brandKit,
  initialSpec,
  initialCopy,
  canEdit,
  saveAction,
}: Props) {
  const [spec, setSpec] = useState<Record<string, unknown>>(initialSpec);
  const [copy, setCopy] = useState<CopyMap>(initialCopy);
  const [title, setTitle] = useState(initialTitle);
  const [templateId, setTemplateId] = useState(initialTemplateId);
  const [activeIndex, setActiveIndex] = useState(0);
  const [showSafeZones, setShowSafeZones] = useState(false);
  const [activeProfile, setActiveProfile] = useState(
    formatProfiles[0] ?? 'instagram_feed',
  );
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);
  const [state, formAction, pending] = useActionState(saveAction, initialFormState);

  const compatibleTemplates = useMemo(
    () => listTemplates({ kind, language }),
    [kind, language],
  );
  const tpl =
    getTemplate(templateId) ??
    compatibleTemplates[0] ??
    listTemplates({ kind })[0];

  const colorScheme =
    spec.colorScheme === 'dark' || spec.colorScheme === 'brand'
      ? (spec.colorScheme as ColorSchemeName)
      : ('light' as const);

  const dims = getCanvasDimensions(aspectRatio);
  const previewScale = Math.min(340 / dims.width, 460 / dims.height);

  // Extract editable slide / frame / scene list when multi-item
  const arrayKey =
    kind === 'CAROUSEL' || kind === 'SLIDES'
      ? 'slides'
      : kind === 'STORY'
        ? 'frames'
        : kind === 'REEL'
          ? 'scenes'
          : null;

  const items = useMemo<Array<Record<string, unknown>>>(
    () =>
      arrayKey
        ? Array.isArray(spec[arrayKey])
          ? (spec[arrayKey] as Array<Record<string, unknown>>)
          : []
        : [spec],
    [arrayKey, spec],
  );

  const clampedIdx = Math.max(0, Math.min(activeIndex, Math.max(0, items.length - 1)));
  const currentItem = useMemo(() => items[clampedIdx] ?? {}, [items, clampedIdx]);

  const renderData: TemplateRenderData = useMemo(() => {
    const strVal = (k: string): string | undefined =>
      typeof currentItem[k] === 'string' ? (currentItem[k] as string) : undefined;
    return {
      layout: strVal('layout') ?? strVal('kind'),
      kicker: strVal('kicker'),
      headline: strVal('headline') ?? strVal('heading') ?? strVal('title') ?? strVal('onScreenText'),
      body: strVal('body') ?? strVal('subtitle') ?? strVal('voiceover'),
      quote: strVal('quote'),
      attribution: strVal('attribution'),
      statValue: strVal('statValue') ?? strVal('value'),
      statLabel: strVal('statLabel') ?? strVal('label'),
      items: Array.isArray(currentItem.items)
        ? (currentItem.items as string[])
        : Array.isArray(currentItem.bullets)
          ? (currentItem.bullets as string[])
          : undefined,
      ctaText: strVal('action') ?? strVal('ctaText'),
      slideIndex: clampedIdx,
      slideCount: items.length,
      showSafeZones,
      captionWords:
        typeof currentItem.voiceover === 'string'
          ? (currentItem.voiceover as string)
              .split(/\s+/)
              .filter(Boolean)
              .slice(0, 6)
              .map((w, i) => ({ word: w, active: i === 1 }))
          : undefined,
    };
  }, [currentItem, clampedIdx, items.length, showSafeZones]);

  const headlineFit = useMemo(() => {
    const slot = tpl?.slots.headline ?? {
      maxChars: 80,
      maxLines: 3,
      minFontPx: 32,
      maxFontPx: 64,
      boxWidthPx: 880,
    };
    return fitTextSlot(renderData.headline ?? '', slot);
  }, [renderData.headline, tpl]);

  const updateCurrentItemField = (field: string, value: string) => {
    if (!arrayKey) {
      setSpec((prev) => ({ ...prev, [field]: value }));
      return;
    }
    setSpec((prev) => {
      const list = Array.isArray(prev[arrayKey])
        ? [...(prev[arrayKey] as Array<Record<string, unknown>>)]
        : [];
      const existing = list[clampedIdx] ?? {};
      list[clampedIdx] = { ...existing, [field]: value };
      return { ...prev, [arrayKey]: list };
    });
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

  const handleCopyText = async () => {
    const full = `${currentCopy.caption}${
      currentCopy.hashtags.length > 0 ? `\n\n${currentCopy.hashtags.join(' ')}` : ''
    }`.trim();
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(full);
      setCopiedMsg(`Copied ${activeProfile} caption.`);
      setTimeout(() => setCopiedMsg(null), 2500);
    }
  };

  const handleNativeShare = async () => {
    const full = `${currentCopy.caption}\n${currentCopy.hashtags.join(' ')}`.trim();
    if (typeof navigator !== 'undefined' && 'share' in navigator) {
      try {
        await navigator.share({ title, text: full, url: `/api/assets/${assetId}/export` });
      } catch {
        // User cancelled share sheet
      }
    } else {
      await handleCopyText();
    }
  };

  const Component = tpl?.component;

  return (
    <div className="grid gap-5 xl:grid-cols-[380px_1fr]">
      <div className="space-y-3.5 rounded-[4px] border border-border bg-panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-accent">
            Live preview ({clampedIdx + 1}/{items.length})
          </span>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-muted">
            <input
              type="checkbox"
              checked={showSafeZones}
              onChange={(e) => setShowSafeZones(e.target.checked)}
              className="size-4 rounded-[3px] border-border-field accent-[#7CC8F0]"
            />
            <span>Safe zones</span>
          </label>
        </div>

        <div
          className="relative mx-auto overflow-hidden rounded-[3px] border border-border bg-panel-2"
          style={{
            width: Math.round(dims.width * previewScale),
            height: Math.round(dims.height * previewScale),
          }}
        >
          {Component ? (
            <div
              style={{
                width: dims.width,
                height: dims.height,
                transform: `scale(${previewScale})`,
                transformOrigin: 'top left',
              }}
            >
              <Component
                brand={brandKit}
                scheme={colorScheme}
                aspectRatio={aspectRatio}
                language={language}
                data={renderData}
              />
            </div>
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

        {headlineFit.overflow ? (
          <div className="rounded-[4px] border border-warn bg-warn/12 px-3 py-2 text-xs text-warn">
            Headline may overflow template slot at minimum font size ({headlineFit.fittedFontPx}px).
          </div>
        ) : null}
      </div>

      <form action={formAction} className="space-y-5 rounded-[4px] border border-border bg-panel p-5">
        <input type="hidden" name="specJson" value={JSON.stringify(spec)} />
        <input type="hidden" name="copyJson" value={JSON.stringify(copy)} />

        <div className="grid gap-3.5 sm:grid-cols-3">
          <div>
            <label htmlFor="asset-title" className="mb-1.5 block text-[13px] font-semibold text-fg">
              Asset title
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
            <label htmlFor="asset-template" className="mb-1.5 block text-[13px] font-semibold text-fg">
              Template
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
            <label htmlFor="asset-scheme" className="mb-1.5 block text-[13px] font-semibold text-fg">
              Color scheme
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
                Brand Accent
              </option>
            </select>
          </div>
        </div>

        <div className="space-y-3.5 rounded-[4px] border border-border bg-bg p-4">
          <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-accent">
            {arrayKey ? `Item ${clampedIdx + 1} content` : 'Asset content'}
          </div>
          <div>
            <label htmlFor="asset-headline" className="mb-1.5 flex items-center justify-between text-[13px] font-semibold text-fg">
              <span>Headline / Hook</span>
              <span className="font-mono text-[11px] font-normal text-muted">
                {(renderData.headline ?? '').length} chars
              </span>
            </label>
            <input
              id="asset-headline"
              disabled={!canEdit}
              value={renderData.headline ?? ''}
              onChange={(e) => {
                const key =
                  'headline' in currentItem
                    ? 'headline'
                    : 'heading' in currentItem
                      ? 'heading'
                      : 'onScreenText' in currentItem
                        ? 'onScreenText'
                        : 'title' in currentItem
                          ? 'title'
                          : 'headline';
                updateCurrentItemField(key, e.target.value);
              }}
              className={inputClass}
            />
          </div>

          <div>
            <label htmlFor="asset-body" className="mb-1.5 block text-[13px] font-semibold text-fg">
              Body / Voiceover / Subtitle
            </label>
            <textarea
              id="asset-body"
              rows={3}
              disabled={!canEdit}
              value={renderData.body ?? ''}
              onChange={(e) => {
                const key =
                  'voiceover' in currentItem
                    ? 'voiceover'
                    : 'subtitle' in currentItem
                      ? 'subtitle'
                      : 'body';
                updateCurrentItemField(key, e.target.value);
              }}
              className={inputClass}
            />
          </div>
        </div>

        <div className="space-y-3.5 rounded-[4px] border border-border bg-bg p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {(formatProfiles.length > 0 ? formatProfiles : ['instagram_feed']).map((pid) => {
                const active = activeProfile === pid;
                return (
                  <button
                    key={pid}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActiveProfile(pid)}
                    className={`min-h-11 cursor-pointer rounded-[4px] border px-3 font-mono text-xs ${
                      active
                        ? 'border-accent bg-accent/10 font-semibold text-accent'
                        : 'border-border-field text-fg-soft hover:text-fg'
                    }`}
                  >
                    {pid}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyText}
                className={buttonClass({ variant: 'secondary', size: 'sm' })}
              >
                Copy caption
              </button>
              <button
                type="button"
                onClick={handleNativeShare}
                className={buttonClass({ variant: 'secondary', size: 'sm' })}
              >
                Share
              </button>
            </div>
          </div>
          {copiedMsg ? (
            <div role="status" className="text-xs text-accent">
              {copiedMsg}
            </div>
          ) : null}

          <div>
            <label htmlFor="asset-caption" className="mb-1.5 flex items-center justify-between text-[13px] font-semibold text-fg">
              <span>Caption</span>
              <span className="font-mono text-[11px] font-normal text-muted">
                {currentCopy.caption.length} chars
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
            <label htmlFor="asset-hashtags" className="mb-1.5 block text-[13px] font-semibold text-fg">
              Hashtags (space/comma separated)
            </label>
            <input
              id="asset-hashtags"
              disabled={!canEdit}
              value={currentCopy.hashtags.join(' ')}
              onChange={(e) =>
                updateProfileCopy({
                  hashtags: e.target.value.split(/[\s,]+/).filter(Boolean),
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
              placeholder="Revision note (optional)"
              className={`${inputClass} max-w-xs`}
            />
            <button
              type="submit"
              disabled={pending}
              aria-busy={pending}
              className={buttonClass({ variant: 'primary' })}
            >
              {pending ? <Spinner size={14} /> : null}
              <span>{pending ? 'Saving…' : 'Save spec & re-run QA'}</span>
            </button>
            {state.error ? (
              <span role="alert" className="inline-flex items-center gap-1.5 text-xs text-danger">
                <CrossMark size={9} color="#FF6B57" />
                <span>{state.error}</span>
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

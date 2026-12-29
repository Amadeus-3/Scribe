import { RECOMMENDED_MODELS, findMediaModel, type Settings } from '@scribe/core';
import { ActionForm } from '@/components/action-form';
import { Card, Field, inputClass } from '@/components/ui';
import { saveModelSettingsAction } from '@/server/actions';

type ModelKind = keyof typeof RECOMMENDED_MODELS;
interface ModelOption {
  id: string;
  name: string;
  price?: string;
}

const usd = (amount: number) => `$${Number(amount.toFixed(3))}`;

/** Recommended models first, then everything else the last sync found. */
function ModelSelect({
  kind,
  name,
  label,
  value,
  models,
  disabled,
  hint,
}: {
  kind: ModelKind;
  name: string;
  label: string;
  value: string;
  models: readonly ModelOption[];
  disabled: boolean;
  hint?: string;
}) {
  const recommended: ReadonlyArray<{ id: string; name?: string; note: string }> =
    RECOMMENDED_MODELS[kind];
  const names = new Map(models.map((model) => [model.id, model.name]));
  const others = models.filter(({ id }) => !recommended.some((pick) => pick.id === id));
  const listed = names.has(value) || recommended.some(({ id }) => id === value);
  return (
    <Field label={label} name={name} hint={hint}>
      {/* A saved form resets, and a select would go back to the value it first
          loaded with: the key makes it start again from the saved one. */}
      <select
        key={value}
        id={name}
        name={name}
        defaultValue={value}
        disabled={disabled}
        className={inputClass}
      >
        {!listed ? <option value={value}>{value} (current)</option> : null}
        <optgroup label="Recommended">
          {recommended.map(({ id, name: builtInName, note }) => (
            <option key={id} value={id}>
              {builtInName ?? names.get(id) ?? id} · {note}
            </option>
          ))}
        </optgroup>
        {others.length > 0 ? (
          <optgroup label="All models">
            {others.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}
                {model.price ? ` · ${model.price}` : ''}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
    </Field>
  );
}

function Toggle({
  name,
  label,
  checked,
  disabled,
}: {
  name: string;
  label: string;
  checked: boolean;
  disabled: boolean;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-border-field bg-bg px-3 py-2 text-sm">
      <input
        type="checkbox"
        name={name}
        defaultChecked={checked}
        disabled={disabled}
        className="size-4 accent-accent"
      />
      <span>{label}</span>
    </label>
  );
}

/** Every model Plurafold uses, in one form. All of them run through OpenRouter. */
export function ModelSettings({ settings, canEdit }: { settings: Settings; canEdit: boolean }) {
  const { models, media_models: media, media_catalog: catalog } = settings;
  const text = settings.openrouter.modelCatalog.map((model) => ({
    id: model.id,
    name: model.name,
    price:
      model.promptPriceUsdPerToken !== null && model.completionPriceUsdPerToken !== null
        ? `${usd(model.promptPriceUsdPerToken * 1e6)} in, ${usd(model.completionPriceUsdPerToken * 1e6)} out per 1M tokens`
        : undefined,
  }));
  const voices = findMediaModel(catalog, 'voice', media.voice.model)?.voices ?? [];
  // Model names are long, so pairs only share a row where there is room.
  const row = 'grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-1 2xl:grid-cols-2';
  const section = 'grid gap-3 border-t border-border pt-4';
  const disabled = !canEdit;

  return (
    <Card
      id="models"
      title="AI models"
      description="Text, pictures, voice, music and video all run on your OpenRouter key."
    >
      <ActionForm action={saveModelSettingsAction} submitLabel="Save models" hideSubmit={disabled}>
        <fieldset className="grid gap-3">
          <legend className="mb-2 text-sm font-medium">Writing</legend>
          <ModelSelect
            kind="text"
            name="models.ideas"
            label="Campaign ideas"
            value={models.ideas}
            models={text}
            disabled={disabled}
            hint="Two short calls each time. A slow model can run out of time."
          />
          <ModelSelect
            kind="text"
            name="models.draft"
            label="Articles and social posts"
            value={models.draft}
            models={text}
            disabled={disabled}
          />
          <div className={row}>
            <ModelSelect
              kind="text"
              name="models.brief"
              label="Briefs"
              value={models.brief}
              models={text}
              disabled={disabled}
            />
            <ModelSelect
              kind="text"
              name="models.qa"
              label="Quality checks"
              value={models.qa}
              models={text}
              disabled={disabled}
            />
          </div>
        </fieldset>

        <fieldset className={section}>
          <legend className="sr-only">Pictures</legend>
          <div className={row}>
            <ModelSelect
              kind="image"
              name="image.model"
              label="Pictures"
              value={media.image.model}
              models={catalog.image}
              disabled={disabled}
            />
            <Field
              label="Picture quality"
              name="image.quality"
              hint="Only some models have this choice. High costs more on them."
            >
              <select
                key={media.image.quality}
                id="image.quality"
                name="image.quality"
                defaultValue={media.image.quality}
                disabled={disabled}
                className={inputClass}
              >
                <option value="high">High</option>
                <option value="low">Low</option>
              </select>
            </Field>
          </div>
        </fieldset>

        <fieldset className={section}>
          <legend className="sr-only">Reel voice-over</legend>
          <Toggle
            name="voice.enabled"
            label="Voice-over on reels"
            checked={media.voice.enabled}
            disabled={disabled}
          />
          <div className={row}>
            <ModelSelect
              kind="voice"
              name="voice.model"
              label="Voice model"
              value={media.voice.model}
              models={catalog.voice.map((model) => ({
                ...model,
                price: `${usd(model.usdPerMillionChars)} per 1M characters`,
              }))}
              disabled={disabled}
            />
            <Field
              label="Voice"
              name="voice.voice"
              hint={
                voices.length > 0
                  ? `Empty uses ${voices[0]}. After changing the model, save to see its voices.`
                  : 'Empty uses the model’s own default voice.'
              }
            >
              <input
                id="voice.voice"
                name="voice.voice"
                list="voice-options"
                defaultValue={media.voice.voice === 'default' ? '' : media.voice.voice}
                disabled={disabled}
                autoComplete="off"
                className={inputClass}
              />
              <datalist id="voice-options">
                {voices.map((voice) => (
                  <option key={voice} value={voice} />
                ))}
              </datalist>
            </Field>
          </div>
        </fieldset>

        <fieldset className={section}>
          <legend className="sr-only">Reel music</legend>
          <Toggle
            name="music.enabled"
            label="Background music on reels"
            checked={media.music.enabled}
            disabled={disabled}
          />
          <ModelSelect
            kind="music"
            name="music.model"
            label="Music model"
            value={media.music.model}
            models={catalog.music.map((model) => ({
              ...model,
              price: `${usd(model.usdPerTrack)} a track`,
            }))}
            disabled={disabled}
          />
        </fieldset>

        <fieldset className={section}>
          <legend className="sr-only">Reel video</legend>
          <div className={row}>
            <ModelSelect
              kind="video"
              name="video.model"
              label="Video model"
              value={media.video.model}
              models={catalog.video.map((model) => ({
                ...model,
                price: `${usd(model.usdPerSecond)} a second`,
              }))}
              disabled={disabled}
            />
            <Field
              label="Moving pictures per reel"
              name="video.clipsPerReel"
              hint="Brings AI-made pictures to life. Your own photos are never animated."
            >
              <select
                key={media.video.clipsPerReel}
                id="video.clipsPerReel"
                name="video.clipsPerReel"
                defaultValue={media.video.clipsPerReel}
                disabled={disabled}
                className={inputClass}
              >
                <option value={0}>None, pictures stay still</option>
                <option value={1}>1</option>
                <option value={2}>2</option>
                <option value={3}>3</option>
              </select>
            </Field>
          </div>
          <Field
            label="Cost limit per social asset (USD)"
            name="per_asset_cost_ceiling_usd"
            hint="A clip that would go over it is skipped, and the picture stays still. 0 means no limit."
          >
            <input
              id="per_asset_cost_ceiling_usd"
              name="per_asset_cost_ceiling_usd"
              type="number"
              min={0}
              step="any"
              defaultValue={settings.per_asset_cost_ceiling_usd}
              disabled={disabled}
              className={inputClass}
            />
          </Field>
        </fieldset>
      </ActionForm>
    </Card>
  );
}

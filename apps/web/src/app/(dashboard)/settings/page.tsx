import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Link from 'next/link';
import {
  prisma,
  getGeminiCredentialSummary,
  getVoiceCredentialSummary,
  getEmailConfigSummary,
  getGscCredentialSummary,
  getOpenRouterCredentialSummary,
  getSettingsForActor,
  getWorkspaceForActor,
  listUserMcpTokens,
  derivedSpacingMinutes,
  can,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { absoluteUrl } from '@/lib/app-url';
import { PageHeader, Card, Field, Badge, buttonClass, inputClass } from '@/components/ui';
import { ActionForm } from '@/components/action-form';
import { InlineActionForm } from '@/components/inline-action-form';
import {
  updateSettingsAction,
  saveVoiceSettingsAction,
  setGeminiApiKeyAction,
  setOpenRouterApiKeyAction,
  setGscServiceAccountAction,
  setEmailConfigAction,
  clearEmailConfigAction,
  sendTestEmailAction,
  syncOpenRouterModelsAction,
  changePasswordAction,
  createMcpTokenAction,
  revokeMcpTokenAction,
  renameWorkspaceAction,
} from '@/server/actions';

/** "$5" for whole dollars, "$7.50" otherwise. */
function usd(amount: number): string {
  return Number.isInteger(amount) ? `$${amount}` : `$${amount.toFixed(2)}`;
}

const GEMINI_IMAGE_MODELS = [
  { id: 'gemini-3.1-flash-image', name: 'Gemini 3.1 Flash Image' },
  { id: 'gemini-3-pro-image', name: 'Gemini 3 Pro Image' },
  { id: 'gemini-2.5-flash-image', name: 'Gemini 2.5 Flash Image' },
];

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const justSetUp = (await searchParams).welcome === '1';
  const actor = await requireActor();
  const settings = await getSettingsForActor(prisma, actor);
  // Only the platform workspace manages AI keys and email; every other one
  // uses them, held to a monthly AI cap.
  const workspace = await getWorkspaceForActor(prisma, actor);
  const budgetCap = workspace.monthlyBudgetCapUsd;
  const openRouterCredential = await getOpenRouterCredentialSummary(prisma, actor);
  const geminiCredential = await getGeminiCredentialSummary(prisma, actor);
  const elevenLabsCredential = await getVoiceCredentialSummary(prisma, actor, 'elevenlabs');
  const openAiCredential = await getVoiceCredentialSummary(prisma, actor, 'openai');
  const gscCredential = await getGscCredentialSummary(prisma, actor);
  const emailConfig = await getEmailConfigSummary(prisma, actor);
  const mcpTokens = await listUserMcpTokens(prisma, actor);
  const mcpEndpointUrl = absoluteUrl('/api/mcp');
  const cwd = process.cwd();
  const repoDir = existsSync(resolve(cwd, 'pnpm-workspace.yaml'))
    ? cwd
    : existsSync(resolve(cwd, '../../pnpm-workspace.yaml'))
      ? resolve(cwd, '../..')
      : '/path/to/Scribe';
  const claudeDesktopSnippet = JSON.stringify(
    {
      mcpServers: {
        scribe: {
          command: 'pnpm',
          args: ['--silent', '--dir', repoDir, 'mcp:stdio'],
          env: {
            SCRIBE_MCP_TOKEN: 'scr_paste_your_token_here',
          },
        },
      },
    },
    null,
    2,
  );
  const canEdit = can(actor.role, 'settings.update');
  const modelCatalog = settings.openrouter.modelCatalog;
  const catalogSyncedAt = settings.openrouter.modelCatalogSyncedAt
    ? settings.openrouter.modelCatalogSyncedAt.replace('T', ' ').slice(0, 19)
    : 'Never';

  const numberField = (
    label: string,
    name: string,
    value: number,
    hint?: string,
    limits?: { min?: string; max?: number; locked?: boolean },
  ) => (
    <Field label={label} name={name} hint={hint}>
      <input
        id={name}
        name={name}
        type="number"
        step="any"
        min={limits?.min}
        max={limits?.max}
        defaultValue={value}
        // A disabled input is not submitted, so a locked value is left alone.
        disabled={!canEdit || limits?.locked}
        className={inputClass}
      />
    </Field>
  );

  const checkbox = (name: string, checked: boolean, label: string) => (
    <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[4px] border border-border-field bg-bg px-3 py-2 text-sm">
      <input
        type="checkbox"
        name={name}
        defaultChecked={checked}
        disabled={!canEdit}
        className="size-4 accent-[#7CC8F0]"
      />
      <span>{label}</span>
    </label>
  );

  // Show what the weekly number actually means, so the dial is legible.
  const spacingMinutes = derivedSpacingMinutes(settings.autopilot_articles_per_week);
  const spacingHint = Number.isFinite(spacingMinutes)
    ? `About one article every ${Math.round(spacingMinutes / 60)} hours.`
    : 'Set to 0 to pause drafting.';

  const textModelField = (label: string, name: string, value: string) => {
    const currentInCatalog = modelCatalog.some((model) => model.id === value);
    return (
      <Field
        label={label}
        name={name}
        hint={modelCatalog.length > 0 ? 'Synced OpenRouter models' : 'Sync the catalog first'}
      >
        {modelCatalog.length > 0 ? (
          <select
            id={name}
            name={name}
            defaultValue={value}
            disabled={!canEdit}
            className={inputClass}
          >
            {!currentInCatalog ? <option value={value}>{value} (current)</option> : null}
            {modelCatalog.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name} - {model.id}
              </option>
            ))}
          </select>
        ) : (
          <input
            id={name}
            name={name}
            defaultValue={value}
            disabled={!canEdit}
            className={inputClass}
          />
        )}
      </Field>
    );
  };

  return (
    <>
      <PageHeader
        title="Settings"
        description={
          workspace.isPlatform
            ? 'Workspace, budget, AI models, keys and email.'
            : 'Workspace, budget and AI models.'
        }
        actions={
          <>
            {can(actor.role, 'user.manage') ? (
              <Link href="/team" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                Team
              </Link>
            ) : null}
            <Link href="/audit" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              Audit log
            </Link>
          </>
        }
      />
      {justSetUp ? (
        <div
          role="status"
          className="mb-6 rounded-[4px] border border-accent bg-accent/10 px-4 py-3 text-sm leading-6 text-fg"
        >
          {workspace.isPlatform ? (
            <>
              <span className="font-medium">Your administrator account is ready.</span> Two things
              make the rest work: email delivery below (so invitations and reset links can be
              emailed; until then, copy them from the Team page) and the OpenRouter and Gemini keys
              (so the pipeline can draft). Then add a site and invite your team.
            </>
          ) : (
            <>
              <span className="font-medium">Your workspace is ready.</span> AI and email are
              provided, so next add a site and invite your team.
            </>
          )}
        </div>
      ) : null}
      {!canEdit ? <p className="mb-3 text-sm text-muted">Read-only — Admin can edit.</p> : null}
      {canEdit ? (
        <Card title="Workspace" className="mb-4">
          <ActionForm action={renameWorkspaceAction} submitLabel="Save name">
            <Field label="Workspace name" name="workspaceName">
              <input
                id="workspaceName"
                name="workspaceName"
                type="text"
                required
                maxLength={120}
                defaultValue={workspace.name}
                autoComplete="organization"
                className={`${inputClass} max-w-md`}
              />
            </Field>
          </ActionForm>
        </Card>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <Card title="Budget & pipeline">
          <ActionForm action={updateSettingsAction} submitLabel="Save settings">
            <div className="grid grid-cols-2 gap-3">
              {budgetCap === null
                ? numberField(
                    'Monthly budget (USD)',
                    'monthly_budget_usd',
                    settings.monthly_budget_usd,
                  )
                : budgetCap > 0
                  ? numberField(
                      'Monthly budget (USD)',
                      'monthly_budget_usd',
                      settings.monthly_budget_usd,
                      `Up to ${usd(budgetCap)}`,
                      { min: '0.01', max: budgetCap },
                    )
                  : numberField(
                      'Monthly budget (USD)',
                      'monthly_budget_usd',
                      0,
                      'AI is switched off for workspaces on this server.',
                      { locked: true },
                    )}
              {numberField(
                'Per-article ceiling (USD)',
                'per_article_cost_ceiling_usd',
                settings.per_article_cost_ceiling_usd,
              )}
              {numberField(
                'Keyword buffer target',
                'keyword_buffer_target',
                settings.keyword_buffer_target,
              )}
            </div>
            <div className="mt-1 grid grid-cols-3 gap-3">
              {textModelField('Brief model', 'models.brief', settings.models.brief)}
              {textModelField('Draft model', 'models.draft', settings.models.draft)}
              {textModelField('QA model', 'models.qa', settings.models.qa)}
            </div>
            <div className="mt-1 grid gap-3 sm:grid-cols-2">
              <Field label="Image provider" name="imageGeneration.provider">
                <div className="rounded-md border border-border bg-panel-2 px-2.5 py-1.5 text-sm">
                  <Badge>Gemini</Badge>
                </div>
              </Field>
              <Field label="Image model" name="imageGeneration.model">
                <select
                  id="imageGeneration.model"
                  name="imageGeneration.model"
                  defaultValue={settings.imageGeneration.model}
                  disabled={!canEdit}
                  className={inputClass}
                >
                  {GEMINI_IMAGE_MODELS.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <label className="mt-1 flex items-center gap-2 rounded-md border border-border bg-panel-2 px-3 py-2 text-sm">
              <input
                type="checkbox"
                name="discovery_cron_enabled"
                defaultChecked={settings.discovery_cron_enabled}
                disabled={!canEdit}
              />{' '}
              Enable the weekly trending-topic discovery cron (only runs for sites opted in)
            </label>

            <div className="mt-4 border-t border-border pt-3">
              <h3 className="text-sm font-medium">Autopilot</h3>
              <p className="mt-1 text-xs text-muted">
                Discovers topics and produces complete drafts on its own. Articles always stop at
                review — nothing publishes until you approve it.
              </p>

              {checkbox(
                'autopilot_enabled',
                settings.autopilot_enabled,
                'Enable autopilot (per-site opt-in also required)',
              )}

              <div className="mt-2 grid grid-cols-2 gap-3">
                {numberField(
                  'Articles per week (per site)',
                  'autopilot_articles_per_week',
                  settings.autopilot_articles_per_week,
                  spacingHint,
                )}
                {numberField(
                  'Max awaiting review',
                  'autopilot_max_unreviewed',
                  settings.autopilot_max_unreviewed,
                  'Drafting pauses at this many unreviewed. 0 = no limit.',
                )}
                {numberField(
                  'Minimum spacing (minutes)',
                  'autopilot_min_spacing_minutes',
                  settings.autopilot_min_spacing_minutes,
                  '0 spreads them evenly across the week.',
                )}
                {numberField(
                  'Budget reserve (%)',
                  'autopilot_budget_reserve_pct',
                  settings.autopilot_budget_reserve_pct,
                  'Held back so you can still fix drafts by hand.',
                )}
                {numberField(
                  'Max in-body images',
                  'autopilot_max_inline_images',
                  settings.autopilot_max_inline_images,
                )}
                {numberField(
                  'Discover below N keywords',
                  'autopilot_keyword_buffer_low_water',
                  settings.autopilot_keyword_buffer_low_water,
                )}
              </div>

              <div className="mt-2 grid gap-1">
                {checkbox(
                  'autopilot_assign_taxonomy',
                  settings.autopilot_assign_taxonomy,
                  'Auto-assign category and tags',
                )}
                {checkbox(
                  'autopilot_generate_hero_image',
                  settings.autopilot_generate_hero_image,
                  'Generate a hero image',
                )}
                {checkbox(
                  'autopilot_generate_inline_images',
                  settings.autopilot_generate_inline_images,
                  'Generate in-body images',
                )}
              </div>

              <div className="mt-2 grid grid-cols-3 gap-3">
                {numberField(
                  'Run from (hour)',
                  'autopilot_run_window.startHour',
                  settings.autopilot_run_window.startHour,
                )}
                {numberField(
                  'Run until (hour)',
                  'autopilot_run_window.endHour',
                  settings.autopilot_run_window.endHour,
                )}
                {numberField(
                  'UTC offset (minutes)',
                  'autopilot_run_window.timezoneOffsetMinutes',
                  settings.autopilot_run_window.timezoneOffsetMinutes,
                )}
              </div>
            </div>

            <div className="mt-4 border-t border-border pt-3">
              <h3 className="text-sm font-medium">Review digest</h3>
              {checkbox(
                'review_digest_enabled',
                settings.review_digest_enabled,
                'Email me when articles are ready to review',
              )}
              <div className="mt-2 grid grid-cols-2 gap-3">
                {numberField(
                  'Send at (hour, UTC)',
                  'review_digest_hour_utc',
                  settings.review_digest_hour_utc,
                )}
                {numberField(
                  'Only if at least N articles',
                  'review_digest_min_articles',
                  settings.review_digest_min_articles,
                )}
              </div>
              <div className="mt-2">
                <Field
                  label="Recipients"
                  name="review_digest_recipients"
                  hint="Comma separated. Leave blank to email every Admin and Editor."
                >
                  <input
                    id="review_digest_recipients"
                    name="review_digest_recipients"
                    defaultValue={settings.review_digest_recipients.join(', ')}
                    disabled={!canEdit}
                    className={inputClass}
                  />
                </Field>
              </div>
            </div>
          </ActionForm>
        </Card>

        <div className="grid content-start gap-4">
          <Card
            title="Your password"
            description="Changing it signs nobody out, and cancels any reset link issued for you."
          >
            <ActionForm action={changePasswordAction} submitLabel="Change password">
              <Field label="Current password" name="currentPassword">
                <input
                  id="currentPassword"
                  name="currentPassword"
                  type="password"
                  required
                  autoComplete="current-password"
                  className={inputClass}
                />
              </Field>
              <Field label="New password" name="newPassword" hint="At least 10 characters.">
                <input
                  id="newPassword"
                  name="newPassword"
                  type="password"
                  required
                  minLength={10}
                  autoComplete="new-password"
                  className={inputClass}
                />
              </Field>
              <Field label="Confirm new password" name="confirmPassword">
                <input
                  id="confirmPassword"
                  name="confirmPassword"
                  type="password"
                  required
                  autoComplete="new-password"
                  className={inputClass}
                />
              </Field>
            </ActionForm>
          </Card>

          <Card
            title="MCP connections (Claude & ChatGPT)"
            description="Draft and revise articles using your Claude or ChatGPT subscription instead of OpenRouter. Drafts always land in PENDING_REVIEW — MCP clients can never approve or publish."
          >
            <div className="grid gap-3 text-xs">
              <div>
                <div className="mb-1 font-medium text-fg">Remote MCP URL</div>
                <code className="block select-all break-all rounded-md border border-border bg-panel-2 px-2.5 py-1.5 text-fg">
                  {mcpEndpointUrl}
                </code>
              </div>

              <ActionForm
                action={createMcpTokenAction}
                submitLabel="Create MCP token"
                className="border-t border-border pt-3"
              >
                <Field
                  label="Token name"
                  name="name"
                  hint="Shown once on creation. Use Bearer auth or local stdio."
                >
                  <input
                    id="mcp-token-name"
                    name="name"
                    type="text"
                    required
                    maxLength={80}
                    placeholder="Claude Desktop"
                    className={inputClass}
                  />
                </Field>
              </ActionForm>

              {mcpTokens.length > 0 ? (
                <div className="grid gap-2 border-t border-border pt-3">
                  <div className="font-medium text-fg">Active tokens ({mcpTokens.length})</div>
                  {mcpTokens.map((token) => (
                    <div
                      key={token.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-border bg-panel-2 px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-fg">{token.name}</div>
                        <div className="text-[11px] text-muted">
                          <code>{token.prefix}…</code>
                          {' · '}
                          {token.lastUsedAt
                            ? `used ${token.lastUsedAt.toISOString().slice(0, 10)}`
                            : `created ${token.createdAt.toISOString().slice(0, 10)}`}
                        </div>
                      </div>
                      <InlineActionForm
                        action={revokeMcpTokenAction}
                        submitLabel="Revoke"
                        submitVariant="danger"
                      >
                        <input type="hidden" name="tokenId" value={token.id} />
                      </InlineActionForm>
                    </div>
                  ))}
                </div>
              ) : null}

              <details className="border-t border-border pt-3 text-muted">
                <summary className="cursor-pointer font-medium text-fg">
                  Setup guides (Claude &amp; ChatGPT)
                </summary>
                <div className="mt-2 grid gap-2.5 leading-5">
                  <div>
                    <div className="font-medium text-fg">1. Claude.ai / ChatGPT (HTTPS OAuth)</div>
                    <p>
                      Expose Scribe over HTTPS (e.g. Cloudflare Tunnel or your domain) and add{' '}
                      <code>{mcpEndpointUrl}</code> as a custom MCP connector — OAuth 2.1 signs you
                      in automatically.
                    </p>
                  </div>
                  <div>
                    <div className="font-medium text-fg">2. Claude Code (HTTP + Bearer token)</div>
                    <code className="mt-1 block select-all break-all rounded-md border border-border bg-panel-2 px-2 py-1.5 text-[11px] text-fg">
                      {`claude mcp add --transport http scribe ${mcpEndpointUrl} --header "Authorization: Bearer scr_..."`}
                    </code>
                  </div>
                  <div>
                    <div className="font-medium text-fg">
                      3. Claude Desktop (Local stdio — no HTTPS needed)
                    </div>
                    <pre className="mt-1 overflow-x-auto rounded-md border border-border bg-panel-2 p-2 text-[11px] text-fg">
                      {claudeDesktopSnippet}
                    </pre>
                  </div>
                </div>
              </details>
            </div>
          </Card>

          {!workspace.isPlatform ? (
            <Card title="AI and email">
              <p className="text-sm leading-6 text-muted">
                {budgetCap !== null && budgetCap > 0
                  ? `AI and email are provided by Scribe. Your workspace can spend up to ${usd(budgetCap)} a month on AI.`
                  : 'Email is provided by Scribe. AI is switched off for workspaces on this server.'}
              </p>
            </Card>
          ) : null}

          {workspace.isPlatform ? (
            <Card
              title="Email delivery"
              description="SMTP used to email invitations, password reset links and the review digest. Optional: invite and reset links can always be copied from the Team page. The URL is stored encrypted; the environment EMAIL_SERVER/EMAIL_FROM remain a fallback."
            >
              <div className="grid gap-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">Status</span>
                  <Badge tone={emailConfig.configured ? 'ok' : 'warn'}>
                    {emailConfig.configured ? `configured (${emailConfig.source})` : 'not set'}
                  </Badge>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">From</span>
                  <span className="truncate">{emailConfig.from ?? '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">Env fallback</span>
                  <span>{emailConfig.hasEnvFallback ? 'Yes' : 'No'}</span>
                </div>
              </div>
              {canEdit ? (
                <>
                  <ActionForm
                    action={setEmailConfigAction}
                    submitLabel="Save email settings"
                    className="mt-3 border-t border-border pt-3"
                  >
                    <Field
                      label="SMTP URL"
                      name="serverUrl"
                      hint="smtp://user:password@host:587 or smtps://…:465. Write-only; never shown again."
                    >
                      <input
                        id="serverUrl"
                        name="serverUrl"
                        type="password"
                        autoComplete="off"
                        placeholder="smtp://user:password@smtp.example.com:587"
                        className={inputClass}
                      />
                    </Field>
                    <Field label="From" name="from">
                      <input
                        id="from"
                        name="from"
                        type="text"
                        defaultValue={emailConfig.from ?? ''}
                        placeholder="Scribe <no-reply@example.com>"
                        className={inputClass}
                      />
                    </Field>
                  </ActionForm>
                  <div className="mt-3 flex flex-wrap items-start gap-4 border-t border-border pt-3">
                    <ActionForm
                      action={sendTestEmailAction}
                      submitLabel="Send test email to me"
                      submitVariant="secondary"
                    >
                      <></>
                    </ActionForm>
                    {emailConfig.hasStoredConfig ? (
                      <ActionForm
                        action={clearEmailConfigAction}
                        submitLabel="Remove stored settings"
                        submitVariant="danger"
                      >
                        <></>
                      </ActionForm>
                    ) : null}
                  </div>
                </>
              ) : null}
            </Card>
          ) : null}

          {workspace.isPlatform ? (
            <Card
              title="Gemini API key"
              description="Stored encrypted and used for article and social images."
            >
              <div className="grid gap-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">Status</span>
                  <Badge tone={geminiCredential.configured ? 'ok' : 'muted'}>
                    {geminiCredential.configured ? 'configured' : 'not set'}
                  </Badge>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">Stored key</span>
                  <span>{geminiCredential.hasStoredKey ? 'Yes' : 'No'}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">Env fallback</span>
                  <span>{geminiCredential.hasEnvFallback ? 'Yes' : 'No'}</span>
                </div>
              </div>
              {canEdit ? (
                <ActionForm
                  action={setGeminiApiKeyAction}
                  submitLabel="Save key"
                  className="mt-3 border-t border-border pt-3"
                >
                  <Field label="API key" name="geminiApiKey">
                    <input
                      id="geminiApiKey"
                      name="geminiApiKey"
                      type="password"
                      required
                      className={inputClass}
                      autoComplete="off"
                    />
                  </Field>
                </ActionForm>
              ) : null}
            </Card>
          ) : null}

          {/* Other workspaces see no key status, so a read-only view would be empty. */}
          {workspace.isPlatform || canEdit ? (
            <Card
              title="Reel voice-over"
              description="Without a provider, reels are made with captions and no voice."
            >
              {workspace.isPlatform ? (
                <div className="grid gap-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted">ElevenLabs key</span>
                    <Badge tone={elevenLabsCredential.configured ? 'ok' : 'muted'}>
                      {elevenLabsCredential.configured ? 'configured' : 'not set'}
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted">OpenAI key</span>
                    <Badge tone={openAiCredential.configured ? 'ok' : 'muted'}>
                      {openAiCredential.configured ? 'configured' : 'not set'}
                    </Badge>
                  </div>
                </div>
              ) : null}
              {canEdit ? (
                <ActionForm
                  action={saveVoiceSettingsAction}
                  submitLabel="Save voice"
                  className={workspace.isPlatform ? 'mt-3 border-t border-border pt-3' : undefined}
                >
                  <Field label="Provider" name="ttsProvider">
                    <select
                      id="ttsProvider"
                      name="ttsProvider"
                      defaultValue={settings.tts_provider}
                      className={inputClass}
                    >
                      <option value="mock">No voice (captions only)</option>
                      <option value="elevenlabs">ElevenLabs</option>
                      <option value="openai">OpenAI</option>
                    </select>
                  </Field>
                  <Field label="Voice ID (empty for the default voice)" name="ttsVoice">
                    <input
                      id="ttsVoice"
                      name="ttsVoice"
                      defaultValue={
                        settings.tts_default_voice === 'default' ? '' : settings.tts_default_voice
                      }
                      className={inputClass}
                    />
                  </Field>
                  {workspace.isPlatform ? (
                    <Field label="API key (empty keeps the saved one)" name="voiceApiKey">
                      <input
                        id="voiceApiKey"
                        name="voiceApiKey"
                        type="password"
                        className={inputClass}
                        autoComplete="off"
                      />
                    </Field>
                  ) : null}
                </ActionForm>
              ) : null}
            </Card>
          ) : null}

          {workspace.isPlatform ? (
            <Card
              title="OpenRouter API key"
              description="Stored encrypted and used for model sync, style suggestions, and article drafts."
            >
              <div className="grid gap-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">Status</span>
                  <Badge tone={openRouterCredential.configured ? 'ok' : 'muted'}>
                    {openRouterCredential.configured ? 'configured' : 'not set'}
                  </Badge>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">Stored key</span>
                  <span>{openRouterCredential.hasStoredKey ? 'Yes' : 'No'}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">Env fallback</span>
                  <span>{openRouterCredential.hasEnvFallback ? 'Yes' : 'No'}</span>
                </div>
              </div>
              {canEdit ? (
                <ActionForm
                  action={setOpenRouterApiKeyAction}
                  submitLabel="Save key"
                  className="mt-3 border-t border-border pt-3"
                >
                  <Field label="API key" name="openrouterApiKey">
                    <input
                      id="openrouterApiKey"
                      name="openrouterApiKey"
                      type="password"
                      required
                      className={inputClass}
                      autoComplete="off"
                    />
                  </Field>
                </ActionForm>
              ) : null}
            </Card>
          ) : null}

          <Card
            title="Google Search Console"
            description="Service-account JSON (read-only) for trending-topic discovery. Add the service account's email as a user on each GSC property."
          >
            <div className="grid gap-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Status</span>
                <Badge tone={gscCredential.configured ? 'ok' : 'muted'}>
                  {gscCredential.configured ? 'configured' : 'not set'}
                </Badge>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Stored key</span>
                <span>{gscCredential.hasStoredKey ? 'Yes' : 'No'}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Env fallback</span>
                <span>{gscCredential.hasEnvFallback ? 'Yes' : 'No'}</span>
              </div>
            </div>
            {canEdit ? (
              <ActionForm
                action={setGscServiceAccountAction}
                submitLabel="Save service account"
                className="mt-3 border-t border-border pt-3"
              >
                <Field
                  label="Service-account JSON"
                  name="serviceAccountJson"
                  hint="Paste the full JSON key. Stored encrypted; never returned to the browser."
                >
                  <textarea
                    id="serviceAccountJson"
                    name="serviceAccountJson"
                    required
                    rows={5}
                    className={`${inputClass} font-mono text-xs`}
                    autoComplete="off"
                    placeholder='{ "type": "service_account", "client_email": "...", "private_key": "..." }'
                  />
                </Field>
              </ActionForm>
            ) : null}
          </Card>

          <Card
            title="OpenRouter catalog"
            description="Text-in / text-out models available for brief, draft, and QA generation."
          >
            <div className="grid gap-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Provider</span>
                <Badge>OpenRouter</Badge>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Models synced</span>
                <span className="tabular-nums">{modelCatalog.length}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Last sync</span>
                <span className="text-right tabular-nums">{catalogSyncedAt}</span>
              </div>
            </div>
            {canEdit ? (
              <ActionForm
                action={syncOpenRouterModelsAction}
                submitLabel="Sync catalog"
                className="mt-3 border-t border-border pt-3"
              >
                <input type="hidden" name="provider" value="openrouter" />
              </ActionForm>
            ) : null}
          </Card>
        </div>
      </div>
    </>
  );
}

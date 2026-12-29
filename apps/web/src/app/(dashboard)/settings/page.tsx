import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Link from 'next/link';
import {
  prisma,
  getEmailConfigSummary,
  getGscCredentialSummary,
  getOpenRouterCredentialSummary,
  getSettingsForActor,
  listUserMcpTokens,
  derivedSpacingMinutes,
  can,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { absoluteUrl } from '@/lib/app-url';
import { PageHeader, Card, Field, Badge, buttonClass, inputClass } from '@/components/ui';
import { ActionForm } from '@/components/action-form';
import { InlineActionForm } from '@/components/inline-action-form';
import { ModelSettings } from '@/components/model-settings';
import {
  updateSettingsAction,
  setOpenRouterApiKeyAction,
  setGscServiceAccountAction,
  setEmailConfigAction,
  clearEmailConfigAction,
  sendTestEmailAction,
  syncOpenRouterModelsAction,
  changePasswordAction,
  createMcpTokenAction,
  revokeMcpTokenAction,
} from '@/server/actions';

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const justSetUp = (await searchParams).welcome === '1';
  const actor = await requireActor();
  const settings = await getSettingsForActor(prisma, actor);
  const openRouterCredential = await getOpenRouterCredentialSummary(prisma, actor);
  const gscCredential = await getGscCredentialSummary(prisma, actor);
  const emailConfig = await getEmailConfigSummary(prisma, actor);
  const mcpTokens = await listUserMcpTokens(prisma, actor);
  const mcpEndpointUrl = absoluteUrl('/api/mcp');
  const cwd = process.cwd();
  const repoDir = existsSync(resolve(cwd, 'pnpm-workspace.yaml'))
    ? cwd
    : existsSync(resolve(cwd, '../../pnpm-workspace.yaml'))
      ? resolve(cwd, '../..')
      : '/path/to/Plurafold';
  const claudeDesktopSnippet = JSON.stringify(
    {
      mcpServers: {
        plurafold: {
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
  const { image, voice, music, video } = settings.media_catalog;
  const syncedModels = settings.openrouter.modelCatalogSyncedAt
    ? [settings.openrouter.modelCatalog, image, voice, music, video].reduce(
        (sum, models) => sum + models.length,
        0,
      )
    : 0;
  const catalogSyncedAt = settings.openrouter.modelCatalogSyncedAt
    ? settings.openrouter.modelCatalogSyncedAt.replace('T', ' ').slice(0, 19)
    : 'Never';

  const numberField = (label: string, name: string, value: number, hint?: string) => (
    <Field label={label} name={name} hint={hint}>
      <input
        id={name}
        name={name}
        type="number"
        step="any"
        defaultValue={value}
        disabled={!canEdit}
        className={inputClass}
      />
    </Field>
  );

  const checkbox = (name: string, checked: boolean, label: string) => (
    <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-border-field bg-bg px-3 py-2 text-sm">
      <input
        type="checkbox"
        name={name}
        defaultChecked={checked}
        disabled={!canEdit}
        className="size-4 accent-accent"
      />
      <span>{label}</span>
    </label>
  );

  // Show what the weekly number actually means, so the dial is legible.
  const spacingMinutes = derivedSpacingMinutes(settings.autopilot_articles_per_week);
  const spacingHint = Number.isFinite(spacingMinutes)
    ? `About one article every ${Math.round(spacingMinutes / 60)} hours.`
    : 'Set to 0 to pause drafting.';

  return (
    <>
      <PageHeader
        eyebrow="Manage"
        lead="Studio"
        title="settings"
        description="Choose your models, manage spending and connect your services."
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
          className="mb-6 rounded-xl border border-ok bg-ok/8 px-4 py-3 text-sm leading-6 text-fg"
        >
          <span className="font-medium">Your administrator account is ready.</span> Two things make
          the rest work: email delivery below (so invitations and reset links can be emailed; until
          then, copy them from the Team page) and the OpenRouter key (so the pipeline can draft).
          Then add a site and invite your team.
        </div>
      ) : null}
      {!canEdit ? (
        <p className="mb-3 text-sm text-muted">
          Only an Admin can change these. Your password and AI app connections are yours to change.
        </p>
      ) : null}
      <nav aria-label="Settings sections" className="studio-jump">
        {Object.entries({
          models: 'AI models',
          budget: 'Budget',
          autopilot: 'Autopilot',
          'api-key': 'API key',
          email: 'Email',
          password: 'Password',
          mcp: 'MCP',
          'search-console': 'Search Console',
          catalog: 'Catalog',
        }).map(([id, label]) => (
          <a key={id} href={'#' + id}>
            {label}
          </a>
        ))}
      </nav>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid gap-4">
          <ModelSettings settings={settings} canEdit={canEdit} />
          <Card id="budget" title="Budget & pipeline">
            <ActionForm
              action={updateSettingsAction}
              submitLabel="Save settings"
              hideSubmit={!canEdit}
            >
              <div className="grid grid-cols-2 gap-3">
                {numberField(
                  'Monthly budget (USD)',
                  'monthly_budget_usd',
                  settings.monthly_budget_usd,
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
                <h3 id="autopilot" className="scroll-mt-6 text-lg font-semibold">
                  Autopilot
                </h3>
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
        </div>

        <div className="grid content-start gap-4">
          <Card
            id="password"
            title="Your password"
            description="Changing it signs out your other devices, disconnects every AI app below, and cancels any reset link issued for you."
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
            id="mcp"
            title="MCP connections (Claude & ChatGPT)"
            description="Draft and revise articles using your Claude or ChatGPT subscription instead of OpenRouter. Drafts always wait for a person's review: a connected app can never approve or publish."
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
                      Expose Plurafold over HTTPS (e.g. Cloudflare Tunnel or your domain) and add{' '}
                      <code>{mcpEndpointUrl}</code> as a custom MCP connector — OAuth 2.1 signs you
                      in automatically.
                    </p>
                  </div>
                  <div>
                    <div className="font-medium text-fg">2. Claude Code (HTTP + Bearer token)</div>
                    <code className="mt-1 block select-all break-all rounded-md border border-border bg-panel-2 px-2 py-1.5 text-[11px] text-fg">
                      {`claude mcp add --transport http plurafold ${mcpEndpointUrl} --header "Authorization: Bearer scr_..."`}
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

          <Card
            id="email"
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
                      placeholder="Plurafold <no-reply@example.com>"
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

          <Card
            id="api-key"
            title="OpenRouter API key"
            description="Stored encrypted. The only AI key Plurafold needs: text, pictures, voice, music and video."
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

          <Card
            id="search-console"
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
            id="catalog"
            title="OpenRouter catalog"
            description="Which models can be picked, and what they cost. Sync now and then to see new ones."
          >
            <div className="grid gap-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Provider</span>
                <Badge>OpenRouter</Badge>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Models synced</span>
                <span className="tabular-nums">{syncedModels}</span>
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

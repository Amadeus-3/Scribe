import { z } from 'zod';
import { DEFAULT_ORGANIZATION_ID } from './organization';

/**
 * The hosted-platform knobs: which workspace belongs to the operator, and how
 * much AI everyone else may spend on the operator's keys.
 *
 * Every workspace runs on the platform workspace's AI keys and email sender,
 * so these limits are what stop a stranger's sign-up from spending the
 * operator's money. Read straight from the environment (not `getEnv()`) because
 * the worker and renderer use them too and do not carry the web-only variables.
 */
export interface PlatformConfig {
  /** The operator's workspace: manages the AI keys and SMTP, is not capped per org. */
  platformOrganizationId: string;
  /** Most any other workspace may spend on AI per calendar month (USD). 0 = none. */
  orgMonthlyCapUsd: number;
  /** Ceiling for all workspaces together, the platform's included (USD). 0 = no ceiling. */
  platformMonthlyBudgetUsd: number;
}

const usd = (fallback: number) => z.coerce.number().finite().min(0).default(fallback);

const PlatformEnvSchema = z.object({
  PLATFORM_ORGANIZATION_ID: z.string().trim().min(1).default(DEFAULT_ORGANIZATION_ID),
  ORG_MONTHLY_BUDGET_CAP_USD: usd(5),
  PLATFORM_MONTHLY_BUDGET_USD: usd(50),
});

/** Parse the platform knobs; a malformed value fails loudly instead of uncapping spend. */
export function platformConfig(raw: NodeJS.ProcessEnv = process.env): PlatformConfig {
  // A blank value is how .env files spell "not set", so it takes the default.
  const filled = Object.fromEntries(
    Object.entries({
      PLATFORM_ORGANIZATION_ID: raw.PLATFORM_ORGANIZATION_ID,
      ORG_MONTHLY_BUDGET_CAP_USD: raw.ORG_MONTHLY_BUDGET_CAP_USD,
      PLATFORM_MONTHLY_BUDGET_USD: raw.PLATFORM_MONTHLY_BUDGET_USD,
    }).filter(([, value]) => value !== undefined && value.trim() !== ''),
  );
  const parsed = PlatformEnvSchema.safeParse(filled);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid platform configuration: ${issues}`);
  }
  return {
    platformOrganizationId: parsed.data.PLATFORM_ORGANIZATION_ID,
    orgMonthlyCapUsd: parsed.data.ORG_MONTHLY_BUDGET_CAP_USD,
    platformMonthlyBudgetUsd: parsed.data.PLATFORM_MONTHLY_BUDGET_USD,
  };
}

export function platformOrganizationId(): string {
  return platformConfig().platformOrganizationId;
}

/** True for the operator's own workspace. */
export function isPlatformOrganization(organizationId: string): boolean {
  return organizationId === platformOrganizationId();
}

/**
 * The monthly AI budget that actually applies to a workspace. The platform's
 * own setting is used as is (0 still means unlimited for the operator); any
 * other workspace is held to the cap, and its "0 = unlimited" means the cap.
 */
export function effectiveMonthlyBudgetUsd(
  organizationId: string,
  configuredUsd: number,
  config: PlatformConfig = platformConfig(),
): number {
  if (organizationId === config.platformOrganizationId) return configuredUsd;
  return configuredUsd > 0
    ? Math.min(configuredUsd, config.orgMonthlyCapUsd)
    : config.orgMonthlyCapUsd;
}

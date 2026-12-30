/**
 * Public surface of @scribe/core (Spec §3.1).
 *
 * This package stays free of framework/UI imports so it is testable in
 * isolation (Spec §15). Domain logic (state machine, Zod schemas, LLM + CMS
 * clients, QA checks) is added here in later phases.
 */

// Configuration
export * from './config/env';

// Security primitives
export * from './crypto/encryption';
export * from './auth/authorize';
export * from './auth/system-actor';
export * from './auth/human-actor';
export * from './auth/mcp-actor';
export * from './auth/password';
export * from './auth/auth-token';
export * from './auth/rate-limit';

// Observability
export * from './observability/logger';

// Domain
export * from './audit/audit-log';
export * from './domain/settings';
export * from './domain/style-guide';
export * from './domain/site';
export * from './domain/keyword';
export * from './domain/article-transitions';
export * from './domain/publish-status';
export * from './domain/state-machine';
export * from './domain/brand';

// Tenancy
export * from './tenancy/organization';
export * from './tenancy/scope';

// Pipeline (autopilot)
export * from './pipeline/pacing';
export * from './pipeline/events';
export * from './pipeline/inngest-server';

// Notifications
export * from './notify/review-digest';
export * from './notify/failure-alert';
export * from './notify/mailer';
export * from './notify/email-config';
export * from './notify/test-email';
export * from './notify/auth-emails';

// AI providers
export * from './ai/openrouter';
export * from './ai/openrouter-chat';
export * from './ai/media-models';
export * from './ai/media-catalog';
export * from './ai/openrouter-http';
export * from './ai/openrouter-image';
export * from './ai/openrouter-music';
export * from './ai/openrouter-video';
export * from './ai/style-guide-suggester';
export * from './ai/article-drafter';

// Trending-topic discovery (pluggable keyword sources)
export * from './keyword-sources/types';
export * from './keyword-sources/site-topics';
export * from './keyword-sources/run-discovery';
export * from './keyword-sources/sources';
export * from './keyword-sources/gsc-source';
export * from './keyword-sources/trends-rss-source';
export * from './keyword-sources/llm-web-source';

// Public site context
export * from './site-context/public-site-context';

// SEO scoring (deterministic, advisory)
export * from './seo/seo-report';
export * from './seo/seo-score';

// Cost/usage accounting + budget guard
export * from './cost/usage';

// CMS publishers
export { CmsRequestError } from './cms/cms-http';
export * from './cms/strapi-publisher';
export * from './cms/strapi-taxonomy';
export * from './cms/site-posts-sync';

// Services (authorize + Zod + audit-in-transaction)
export * from './services/brand-service';
export * from './services/pipeline-service';
export * from './services/site-service';
export * from './services/site-post-service';
export * from './services/style-guide-service';
export * from './services/keyword-service';
export * from './services/article-service';
export * from './services/article-image-file';
export * from './services/publish-recovery';
export * from './services/settings-service';
export * from './services/provider-credential-service';
export * from './services/keyword-discovery-service';
export * from './services/user-service';
export * from './services/auth-service';
export * from './services/mcp-auth-service';

// MCP server
export * from './mcp/server';

// Media storage
export * from './media/storage';
export * from './media/upload';
export * from './media/media-service';

// Brand Kit & extraction
export * from './brand/palette';
export * from './brand/schemas';
export * from './brand/brand-kit-service';
export * from './brand/brand-logo';
export * from './brand/brand-extract';

// Rendering
export * from './render/google-fonts';
export * from './render/renderer';
export * from './render/render-service';

// Format profiles & Media Assets & Exports
export * from './formats/profiles';
export * from './assets/specs';
export * from './assets/asset-transitions';
export * from './assets/asset-qa';
export * from './assets/spec-generator';
export * from './assets/image-pool';
export * from './assets/asset-service';
export * from './assets/content-service';
export * from './assets/reel-media';
export * from './export/zip';
export * from './export/watermark';
export * from './export/bundle';

export * from './domain/user-facing-error';

// Editorial calendar
export * from './calendar/calendar-date';
export * from './calendar/calendar-service';

// Client approval links
export * from './client-share/client-share-service';
export * from './client-share/client-feedback-email';

// Campaigns, Slide Decks (PPTX), TTS & Reel Timeline
export * from './campaign/schemas';
export * from './campaign/brief-generator';
export * from './campaign/campaign-service';
export * from './campaign/idea-schemas';
export * from './campaign/idea-service';
export * from './slides/layout-grid';
export * from './slides/pptx-builder';
export * from './speech/tts';
export * from './speech/voiceover-track';
export * from './speech/voiceover-service';
export * from './render/reel-renderer';

// Database access + generated Prisma types and enums
export type { Db } from './db/types';
export * from './db/client';
export * from '@prisma/client';

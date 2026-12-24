import { z } from 'zod';
import type { LlmUsage } from '../cost/usage';
import {
  OpenRouterChatError,
  PAGE_TIMEOUT_MS,
  completeOpenRouterJson,
  type AiFailure,
  type ChatFetch,
} from './openrouter-chat';

export const SuggestedStyleGuideSchema = z.object({
  systemPrompt: z.string().min(1),
  businessContext: z.string().min(1),
  audienceNotes: z.string().min(1),
  seoGuidance: z.string().min(1),
  imagePromptInstructions: z.string().min(1),
  toneNotes: z.string().min(1),
  formattingRules: z.string().min(1),
  readingLevel: z.string().min(1),
  bannedPhrases: z.array(z.string().min(1)).default([]),
});

export type SuggestedStyleGuide = z.infer<typeof SuggestedStyleGuideSchema>;

export class StyleGuideSuggestionError extends OpenRouterChatError {
  constructor(message: string, failure?: AiFailure, options?: ErrorOptions) {
    super(message, failure, options);
    this.name = 'StyleGuideSuggestionError';
  }
}

/** Room for every field in full. OpenRouter reserves credit for all of it. */
const MAX_SUGGESTION_TOKENS = 8_000;

export function buildStyleGuideSuggestionMessages({
  siteName,
  siteUrl,
  siteText,
  notes,
}: {
  siteName: string;
  siteUrl: string;
  siteText: string;
  notes?: string;
}): Array<{ role: 'system' | 'user'; content: string }> {
  return [
    {
      role: 'system',
      content:
        'You are a senior content strategist for SEO blogs. Return only valid JSON matching the requested keys. Do not include markdown.',
    },
    {
      role: 'user',
      content: [
        `Site name: ${siteName}`,
        `Site URL: ${siteUrl}`,
        notes ? `Owner notes:\n${notes}` : null,
        siteText
          ? `Public site text collected from the website:\n${siteText}`
          : 'No public site text could be collected. Infer cautiously from the site name, URL, and owner notes.',
        '',
        'Create a reusable style guide for article generation. The guide must help an LLM understand the core business, target readers, topic strategy, writing voice, formatting expectations, and image generation direction.',
        '',
        'Return JSON with exactly these keys:',
        '- systemPrompt: complete drafting system prompt for future articles',
        '- businessContext: concise site/business summary, offer, credibility signals, and what the brand should be known for',
        '- audienceNotes: target audience, problems, objections, knowledge level, and desired actions',
        '- seoGuidance: article topics, search intent focus, internal-linking angles, and what to avoid',
        '- imagePromptInstructions: reusable manual image prompt rules including visual style, subject matter, composition, lighting, aspect ratio, brand safety, and things to avoid',
        '- toneNotes: practical voice and tone guidance',
        '- formattingRules: structure rules for article outlines, headings, examples, CTAs, and tables/lists',
        '- readingLevel: short reading-level label',
        '- bannedPhrases: array of phrases to avoid',
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];
}

export async function suggestStyleGuideWithOpenRouter({
  apiKey,
  model,
  siteName,
  siteUrl,
  siteText,
  notes,
  onUsage,
  timeoutMs = PAGE_TIMEOUT_MS,
  fetchFn,
}: {
  apiKey?: string;
  model: string;
  siteName: string;
  siteUrl: string;
  siteText: string;
  notes?: string;
  /** Runs once the answer is in and before it is checked: a rejected one costs money too. */
  onUsage?: (usage: LlmUsage) => void | Promise<void>;
  timeoutMs?: number;
  fetchFn?: ChatFetch;
}): Promise<SuggestedStyleGuide> {
  try {
    return await completeOpenRouterJson({
      apiKey,
      model,
      messages: buildStyleGuideSuggestionMessages({ siteName, siteUrl, siteText, notes }),
      temperature: 0.2,
      maxTokens: MAX_SUGGESTION_TOKENS,
      reasoningEffort: 'low',
      schema: SuggestedStyleGuideSchema,
      onUsage,
      timeoutMs,
      fetchFn,
    });
  } catch (e) {
    if (e instanceof OpenRouterChatError) {
      throw new StyleGuideSuggestionError(e.message, e.failure, { cause: e.cause });
    }
    throw e;
  }
}

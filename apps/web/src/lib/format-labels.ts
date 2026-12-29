import type { CalendarFormat, CampaignDTO } from '@scribe/core';

export const FORMAT_LABELS: Record<CalendarFormat, string> = {
  ARTICLE: 'Article',
  POST: 'Post',
  CAROUSEL: 'Carousel',
  STORY: 'Story',
  REEL: 'Reel',
  SLIDES: 'Slides',
};

export const CAMPAIGN_SOURCE_LABELS: Record<CampaignDTO['source'], string> = {
  MANUAL: 'A topic you gave',
  KEYWORD: 'A keyword',
  ARTICLE_REPURPOSE: 'An article',
  CALENDAR: 'The calendar',
  AUTOPILOT: 'Autopilot',
  SUGGESTION: 'An AI idea',
};

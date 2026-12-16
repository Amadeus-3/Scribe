import { z } from 'zod';

export const BrandStatusSchema = z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']);

const HttpUrlSchema = z
  .string()
  .trim()
  .url('Primary URL must be a valid URL.')
  .refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === 'https:' || protocol === 'http:';
  }, 'Primary URL must use http:// or https://.');

export function slugifyBrandName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'brand';
}

export function parseLanguageList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const code = part.trim().toLowerCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out.length > 0 ? out : ['en'];
}

export const BrandInputSchema = z.object({
  name: z.string().trim().min(1, 'Brand name is required.').max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug may only contain lowercase letters, numbers, and hyphens.')
    .max(80)
    .optional(),
  primaryUrl: HttpUrlSchema,
  languages: z
    .array(z.string().trim().min(2).max(16))
    .min(1)
    .max(12)
    .default(['en']),
  timezone: z.string().trim().min(1).max(64).default('UTC'),
});

export const BrandUpdateSchema = BrandInputSchema.partial().extend({
  name: z.string().trim().min(1, 'Brand name is required.').max(120),
  primaryUrl: HttpUrlSchema,
});

export type BrandInput = z.infer<typeof BrandInputSchema>;
export type BrandUpdateInput = z.infer<typeof BrandUpdateSchema>;

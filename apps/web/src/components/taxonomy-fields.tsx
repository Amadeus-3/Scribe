import { use } from 'react';
import type { SiteTaxonomyDTO } from '@scribe/core';
import { Field, inputClass } from './ui';

/**
 * Waits for the CMS lists, inside a Suspense boundary. Until they arrive, or if
 * they never do, no picker fields are submitted, so saving and approving keep
 * the category and tags already on the article.
 */
export function TaxonomyPicker({
  load,
  categorySlug,
  tagSlugs,
}: {
  load: Promise<SiteTaxonomyDTO | null>;
  categorySlug: string | null;
  tagSlugs: string[];
}) {
  const taxonomy = use(load);
  if (!taxonomy) {
    return (
      <p className="text-xs leading-5 text-muted">
        Couldn’t load categories and tags from your CMS.{' '}
        {categorySlug || tagSlugs.length > 0
          ? 'The ones already chosen are kept.'
          : 'Reload the page to try again.'}
      </p>
    );
  }
  return (
    <TaxonomyFields
      // The inputs only read their starting value once. Start over when the saved
      // choice changes (AI auto-assign), or the next save would undo it.
      key={[categorySlug, ...tagSlugs].join('|')}
      taxonomy={taxonomy}
      categorySlug={categorySlug}
      tagSlugs={tagSlugs}
    />
  );
}

/**
 * Category (single) + tag (multi) pickers, populated from the site's Strapi
 * taxonomy. Rendered inside the review editor form; on save the selected slugs
 * are stored on the article and resolved to Strapi documentIds at publish.
 */
function TaxonomyFields({
  taxonomy,
  categorySlug,
  tagSlugs,
}: {
  taxonomy: SiteTaxonomyDTO;
  categorySlug: string | null;
  tagSlugs: string[];
}) {
  const selectedTags = new Set(tagSlugs);
  // Keep choices the CMS no longer lists on the form. It is submitted whole on
  // every save and approval, so anything missing here would be silently erased.
  const missingCategory =
    categorySlug && !taxonomy.categories.some((category) => category.slug === categorySlug)
      ? categorySlug
      : null;
  const tags = [
    ...taxonomy.tags,
    ...tagSlugs
      .filter((slug) => !taxonomy.tags.some((tag) => tag.slug === slug))
      .map((slug) => ({ slug, name: `${slug} (not in CMS)` })),
  ];
  return (
    <div className="grid gap-3.5 rounded-[4px] border border-border bg-bg p-3.5">
      <input type="hidden" name="taxonomyPicker" value="1" />
      <Field
        label="Category"
        name="categorySlug"
        hint="Connected to the CMS category on publish."
      >
        <select
          id="categorySlug"
          name="categorySlug"
          defaultValue={categorySlug ?? ''}
          className={inputClass}
        >
          <option value="" className="bg-panel text-fg">
            None
          </option>
          {missingCategory ? (
            <option value={missingCategory} className="bg-panel text-fg">
              {missingCategory} (not in CMS)
            </option>
          ) : null}
          {taxonomy.categories.map((category) => (
            <option key={category.slug} value={category.slug} className="bg-panel text-fg">
              {category.name}
            </option>
          ))}
        </select>
      </Field>
      <fieldset className="grid gap-2 border-0 p-0">
        <legend className="text-[13px] font-semibold text-fg">
          Tags <span className="font-normal text-muted">· connected to CMS tags on publish</span>
        </legend>
        {tags.length === 0 ? (
          <span className="text-xs text-muted">No tags found in the CMS.</span>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <label key={tag.slug} className="cursor-pointer">
                <input
                  type="checkbox"
                  name="tagSlugs"
                  value={tag.slug}
                  defaultChecked={selectedTags.has(tag.slug)}
                  className="peer sr-only"
                />
                <span className="inline-flex min-h-11 items-center rounded-full border border-border-field bg-transparent px-3.5 text-[13px] text-fg-soft transition peer-checked:border-accent peer-checked:bg-accent/10 peer-checked:font-semibold peer-checked:text-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent hover:border-caption">
                  {tag.name}
                </span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
    </div>
  );
}

import { z } from 'zod';

export const ExactEditSchema = z.object({
  oldText: z.string().min(1, 'oldText must not be empty.'),
  newText: z.string(),
  replaceAll: z.boolean().default(false),
});
export type ExactEdit = z.infer<typeof ExactEditSchema>;

/**
 * Apply exact find-and-replace edits in order. Each `oldText` must appear
 * exactly once (or `replaceAll` must be set), so an edit can never land in an
 * unintended spot. Line endings are normalized to "\n" first.
 */
export function applyExactEdits(content: string, edits: readonly ExactEdit[]): string {
  let next = content.replace(/\r\n?/g, '\n');
  edits.forEach((edit, index) => {
    const oldText = edit.oldText.replace(/\r\n?/g, '\n');
    const newText = edit.newText.replace(/\r\n?/g, '\n');
    const occurrences = next.split(oldText).length - 1;
    if (occurrences === 0) {
      throw new Error(
        `Edit ${index + 1}: oldText was not found. Copy it exactly from get_article, including punctuation and Markdown.`,
      );
    }
    if (occurrences > 1 && !edit.replaceAll) {
      throw new Error(
        `Edit ${index + 1}: oldText appears ${occurrences} times. Include more surrounding text to make it unique, or set replaceAll: true.`,
      );
    }
    next = edit.replaceAll
      ? next.split(oldText).join(newText)
      : next.replace(oldText, () => newText);
  });
  return next;
}

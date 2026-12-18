/**
 * Wrap text we did not write (web pages, articles, brand extraction) so the
 * model can tell it apart from our instructions. The text cannot close the
 * block early and continue as if it were a prompt.
 */
export function referenceBlock(label: string, text: string): string {
  const contained = text.replace(/<(\/?)\s*reference/gi, '($1reference');
  return `<reference name="${label}">\n${contained}\n</reference>`;
}

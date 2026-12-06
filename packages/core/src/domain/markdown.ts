/**
 * Pure Markdown-to-HTML renderer for CMS targets configured with `HTML` content format.
 * Escapes raw HTML first so untrusted input cannot inject arbitrary tags or unsafe URLs.
 */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeUrl(escapedUrl: string): boolean {
  const url = escapedUrl.trim();
  return /^(?:https?:\/\/|\/(?!\/))[^\s]+$/.test(url);
}

function formatEmphasis(escapedText: string): string {
  return escapedText
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '<em>$1</em>');
}

function renderInline(rawText: string): string {
  // Strip NUL bytes so internal placeholder delimiters cannot collide with input text.
  const escaped = escapeHtml(rawText.replaceAll('\0', ''));
  const tokens: string[] = [];
  const stash = (html: string): string => {
    const idx = tokens.length;
    tokens.push(html);
    return `\0TOK${idx}\0`;
  };

  let out = escaped.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (full, alt: string, url: string) => {
    if (!isSafeUrl(url)) return full;
    return stash(`<img src="${url}" alt="${alt}" />`);
  });

  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label: string, url: string) => {
    if (!isSafeUrl(url)) return full;
    return stash(`<a href="${url}">${formatEmphasis(label)}</a>`);
  });

  out = formatEmphasis(out);
  return out.replace(/\0TOK(\d+)\0/g, (_m, idxStr: string) => tokens[Number(idxStr)] ?? '');
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

export function renderBasicMarkdownToHtml(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const html: string[] = [];
  let listTag: 'ul' | 'ol' | null = null;

  const closeList = () => {
    if (listTag) {
      html.push(`</${listTag}>`);
      listTag = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line) {
      closeList();
      continue;
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) {
      closeList();
      html.push('<hr />');
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      closeList();
      const level = heading[1]?.length ?? 2;
      html.push(`<h${level}>${renderInline(heading[2] ?? '')}</h${level}>`);
      continue;
    }

    if (line.startsWith('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? '')) {
      closeList();
      const headers = splitTableRow(line);
      html.push('<table>');
      html.push(
        `<thead><tr>${headers.map((cell) => `<th>${renderInline(cell)}</th>`).join('')}</tr></thead>`,
      );
      i += 1; // Skip separator row
      const bodyRows: string[] = [];
      while (i + 1 < lines.length) {
        const nextLine = (lines[i + 1] ?? '').trim();
        if (!nextLine.startsWith('|')) break;
        i += 1;
        const cells = splitTableRow(nextLine);
        bodyRows.push(`<tr>${cells.map((cell) => `<td>${renderInline(cell)}</td>`).join('')}</tr>`);
      }
      if (bodyRows.length > 0) {
        html.push(`<tbody>${bodyRows.join('')}</tbody>`);
      }
      html.push('</table>');
      continue;
    }

    const unordered = line.match(/^[-*]\s+(.+)$/);
    if (unordered) {
      if (listTag !== 'ul') {
        closeList();
        html.push('<ul>');
        listTag = 'ul';
      }
      html.push(`<li>${renderInline(unordered[1] ?? '')}</li>`);
      continue;
    }

    const ordered = line.match(/^\d+\.\s+(.+)$/);
    if (ordered) {
      if (listTag !== 'ol') {
        closeList();
        html.push('<ol>');
        listTag = 'ol';
      }
      html.push(`<li>${renderInline(ordered[1] ?? '')}</li>`);
      continue;
    }

    closeList();
    html.push(`<p>${renderInline(line)}</p>`);
  }

  closeList();
  return html.join('\n');
}

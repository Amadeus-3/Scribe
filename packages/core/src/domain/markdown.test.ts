import { describe, it, expect } from 'vitest';
import { renderBasicMarkdownToHtml } from './markdown';

describe('renderBasicMarkdownToHtml', () => {
  it('renders headings h1 through h6 and horizontal rules', () => {
    const out = renderBasicMarkdownToHtml('# H1\n\n## H2\n\n#### H4\n\n---');
    expect(out).toBe('<h1>H1</h1>\n<h2>H2</h2>\n<h4>H4</h4>\n<hr />');
  });

  it('renders bold, italic, links, and inline images', () => {
    const out = renderBasicMarkdownToHtml(
      'Use **low-cost** *index* funds via [SEC guide](https://sec.gov/guide) and ![Chart](https://cdn.example.com/c.png).',
    );
    expect(out).toBe(
      '<p>Use <strong>low-cost</strong> <em>index</em> funds via <a href="https://sec.gov/guide">SEC guide</a> and <img src="https://cdn.example.com/c.png" alt="Chart" />.</p>',
    );
  });

  it('renders unordered and ordered lists cleanly', () => {
    const out = renderBasicMarkdownToHtml('- One\n- Two\n\n1. First\n2. Second');
    expect(out).toBe(
      '<ul>\n<li>One</li>\n<li>Two</li>\n</ul>\n<ol>\n<li>First</li>\n<li>Second</li>\n</ol>',
    );
  });

  it('renders GFM pipe tables with inline formatting', () => {
    const md = [
      '| Bucket | Target |',
      '|---|---|',
      '| **Needs** | 50% |',
      '| Wants | 30% |',
    ].join('\n');
    expect(renderBasicMarkdownToHtml(md)).toBe(
      '<table>\n<thead><tr><th>Bucket</th><th>Target</th></tr></thead>\n<tbody><tr><td><strong>Needs</strong></td><td>50%</td></tr><tr><td>Wants</td><td>30%</td></tr></tbody>\n</table>',
    );
  });

  it('escapes raw HTML tags and rejects unsafe link/image URLs', () => {
    const out = renderBasicMarkdownToHtml(
      '<script>alert(1)</script> [bad](javascript:alert(1)) ![x](data:text/html,hi)',
    );
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(out).not.toContain('href=');
    expect(out).not.toContain('<img');
  });
});

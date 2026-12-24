import { Fragment, useMemo, type ReactNode } from 'react';
import { parseMarkdownBlocks, type Block, type Inline } from '@scribe/core/markdown';

function renderInline(nodes: Inline[]): ReactNode {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text':
        return <Fragment key={index}>{node.text}</Fragment>;
      case 'code':
        return (
          <code
            key={index}
            className="rounded-[3px] bg-panel-2 px-1 py-0.5 font-mono text-[0.85em]"
          >
            {node.text}
          </code>
        );
      case 'strong':
        return (
          <strong key={index} className="font-bold text-fg">
            {renderInline(node.children)}
          </strong>
        );
      case 'em':
        return <em key={index}>{renderInline(node.children)}</em>;
      case 'link':
        return (
          <a
            key={index}
            href={node.href}
            target="_blank"
            rel="noreferrer"
            className="text-accent underline underline-offset-2 hover:text-fg"
          >
            {renderInline(node.children)}
          </a>
        );
      case 'image':
        return (
          <img
            key={index}
            src={node.src}
            alt={node.alt}
            className="my-2 block max-w-full rounded-[4px] border border-border"
          />
        );
    }
  });
}

function renderBlock(block: Block, key: number): ReactNode {
  switch (block.type) {
    case 'heading':
      // The article title is the only h1 on the page.
      return block.level <= 2 ? (
        <h2
          key={key}
          className="mt-4 text-[22px] font-bold leading-snug tracking-[-0.02em] text-fg"
        >
          {renderInline(block.children)}
        </h2>
      ) : (
        <h3 key={key} className="mt-2 text-lg font-bold leading-snug text-fg">
          {renderInline(block.children)}
        </h3>
      );
    case 'paragraph':
      return <p key={key}>{renderInline(block.children)}</p>;
    case 'quote':
      return (
        <blockquote key={key} className="border-l-2 border-accent pl-4 text-fg-soft">
          {renderInline(block.children)}
        </blockquote>
      );
    case 'code':
      return (
        <pre
          key={key}
          className="overflow-x-auto rounded-[4px] border border-border bg-panel-2 px-4 py-3 font-mono text-sm leading-6"
        >
          <code>{block.text}</code>
        </pre>
      );
    case 'rule':
      return <hr key={key} className="my-2 border-0 border-t border-border" />;
    case 'list': {
      const items = block.items.map((item, index) => (
        <li key={index} className="pl-1">
          {renderInline(item.children)}
          {item.lists.map((list, nested) => (
            <div key={nested} className="mt-1.5">
              {renderBlock(list, nested)}
            </div>
          ))}
        </li>
      ));
      return block.ordered ? (
        <ol key={key} start={block.start} className="grid list-decimal gap-1.5 pl-6">
          {items}
        </ol>
      ) : (
        <ul key={key} className="grid list-disc gap-1.5 pl-6">
          {items}
        </ul>
      );
    }
    case 'table':
      return (
        <div key={key} className="overflow-x-auto">
          <table className="w-full text-left text-sm leading-6">
            <thead>
              <tr className="border-b border-border-field">
                {block.header.map((cell, index) => (
                  <th key={index} scope="col" className="px-3 py-2 align-bottom font-bold text-fg">
                    {renderInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-b border-border">
                  {row.map((cell, index) => (
                    <td key={index} className="px-3 py-2 align-top">
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** The draft as a reader will see it, including edits that are not saved yet. */
export function ArticleReader({
  title,
  metaDescription,
  details,
  heroImageSrc,
  markdown,
}: {
  title: string;
  metaDescription: string;
  /** Short facts that are signed along with the text: address, category, tags. */
  details: string[];
  heroImageSrc: string | null;
  markdown: string;
}) {
  const blocks = useMemo(() => parseMarkdownBlocks(markdown), [markdown]);
  return (
    <div className="mx-auto w-full max-w-[70ch]">
      <h1 className="text-[clamp(26px,3vw,34px)] font-extrabold leading-[1.12] tracking-[-0.03em] text-fg">
        {title || 'Untitled article'}
      </h1>
      {metaDescription ? (
        <p className="mt-3 text-[15px] leading-6 text-muted">{metaDescription}</p>
      ) : null}
      {details.length > 0 ? (
        <p className="mt-3 break-words font-mono text-[11px] leading-5 text-caption">
          {details.join(' · ')}
        </p>
      ) : null}
      {heroImageSrc ? (
        <img
          src={heroImageSrc}
          alt={title || 'Article hero image'}
          className="mt-5 aspect-[21/9] w-full rounded-[4px] border border-border bg-panel-2 object-cover"
        />
      ) : null}
      <div className="mt-6 grid gap-4 break-words border-t border-border pt-6 text-[17px] leading-[1.7] text-[#DCE0E8]">
        {blocks.length > 0 ? (
          blocks.map(renderBlock)
        ) : (
          <p className="text-sm text-muted">No draft content yet.</p>
        )}
      </div>
    </div>
  );
}

import { createElement, useMemo, type ReactNode } from 'react';
import DOMPurify from 'dompurify';
import { CopyButton } from './CopyButton';
import type { KnowledgeSection, KnowledgeSnippet } from '../lib/knowledge';

interface KnowledgeMarkdownProps {
  section: KnowledgeSection;
  canRun: boolean;
  onRun: (snippet: KnowledgeSnippet) => void;
  onOpenInBuilder?: (command: string) => void;
}

const SHELL_LANGS = new Set(['', 'sh', 'bash', 'zsh', 'shell']);

function extractRunnableCommand(text: string): string {
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    return trimmed;
  }
  return '';
}

export function KnowledgeMarkdown({ section, canRun, onRun, onOpenInBuilder }: KnowledgeMarkdownProps) {
  const fragment = useMemo(() => DOMPurify.sanitize(section.html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'em', 'strong', 'del', 'blockquote',
      'pre', 'code', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'ul', 'ol', 'li',
    ],
    ALLOWED_ATTR: ['data-snippet', 'start'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  }), [section.html]);

  function render(node: Node, key: number): ReactNode {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (!(node instanceof HTMLElement)) return null;
    const tag = node.localName;
    if (tag === 'pre' && node.dataset.snippet !== undefined) {
      const snippet = section.commands[Number(node.dataset.snippet)];
      if (snippet) {
        const builderCommand = SHELL_LANGS.has(snippet.language.toLowerCase())
          ? extractRunnableCommand(snippet.text)
          : '';
        return (
          <div key={key} id={`${section.id}-snippet-${node.dataset.snippet}`} tabIndex={-1} className="my-3 overflow-hidden rounded border border-border bg-canvas">
            <div className="flex flex-wrap items-center justify-end gap-2 border-b border-border px-2 py-1.5">
              <CopyButton value={snippet.text} />
              {onOpenInBuilder && builderCommand && (
                <button
                  type="button"
                  onClick={() => onOpenInBuilder(builderCommand)}
                  title="Load this command into the interactive Command Builder"
                  className="tactical-transition rounded border border-border px-2 py-0.5 text-[11px] text-ink hover:border-accent/50 hover:text-accent"
                >
                  Open in Builder
                </button>
              )}
              {snippet.recipe && (
                <button
                  type="button"
                  disabled={!canRun}
                  onClick={() => onRun(snippet)}
                  title={canRun ? 'Run against the active job input' : 'Requires an active triage job and an idle recipe runner'}
                  className="rounded border border-border px-2 py-0.5 text-[11px] text-accent disabled:text-muted"
                >
                  Run in Terminal
                </button>
              )}
            </div>
            <pre className="overflow-auto p-3 text-accent"><code>{snippet.text}</code></pre>
          </div>
        );
      }
    }
    const children = Array.from(node.childNodes, render);
    if (tag === 'table') {
      return <div key={key} className="my-3 overflow-x-auto"><table>{children}</table></div>;
    }
    const props = tag === 'ol' && node instanceof HTMLOListElement ? { key, start: node.start } : { key };
    return createElement(tag, props, ...children);
  }

  if (!fragment) return null;
  return <div className="knowledge-markdown">{Array.from(fragment.childNodes, render)}</div>;
}

import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Search, StickyNote } from 'lucide-react';
import { KnowledgeMarkdown } from '../components/KnowledgeMarkdown';
import { knowledgeDomains, knowledgeSections, matchesSearch, sectionSearchText, type KnowledgeSnippet } from '../lib/knowledge';
import { CopyButton } from '../components/CopyButton';
import type { SendToPayload } from '../types/api';

interface OsintNotesViewProps {
  incomingPayload: SendToPayload | null;
  selection: { id: string; commandIndex?: number } | null;
  canRun: boolean;
  onRun: (snippet: KnowledgeSnippet) => void;
  onOpenInBuilder?: (command: string) => void;
}

const STORAGE_KEY = 'anvil_ctf_scratchpad_v1';

export function OsintNotesView({ incomingPayload, selection, canRun, onRun, onOpenInBuilder }: OsintNotesViewProps) {
  const [filter, setFilter] = useState('');
  const [domain, setDomain] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [notes, setNotes] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, notes);
    } catch {
      // ignore storage quota errors
    }
  }, [notes]);

  useEffect(() => {
    if (incomingPayload?.targetTab === 'osint') {
      const line = `[${incomingPayload.label ?? 'indicator'}] ${incomingPayload.payload}`;
      setNotes((prev) => (prev ? `${prev}\n${line}` : line));
    }
  }, [incomingPayload]);

  useEffect(() => {
    if (!selection) return;
    setFilter('');
    setDomain('');
    setSelectedId(selection.id);
    const id = selection.commandIndex === undefined
      ? selection.id : `${selection.id}-snippet-${selection.commandIndex}`;
    const frame = requestAnimationFrame(() => document.getElementById(id)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [selection]);

  const results = useMemo(() => knowledgeSections.filter((section) =>
    (!domain || domain === section.domain) && matchesSearch(sectionSearchText(section), filter),
  ), [domain, filter]);

  const selected = results.find((section) => section.id === selectedId) ?? results[0];
  const siblingSections = useMemo(() => {
    if (!selected) return [];
    return results.filter((section) => section.document === selected.document);
  }, [results, selected]);

  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)]">
      <section className="min-w-0 space-y-3 rounded-lg border border-border bg-surface p-4">
        <h1 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <BookOpen aria-hidden="true" className="h-4 w-4 text-accent" />
          Offline Knowledge Hub
        </h1>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Knowledge domain">
          {['', ...knowledgeDomains].map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={domain === item}
              onClick={() => setDomain(item)}
              className="rounded-full border border-border px-2.5 py-1 text-xs text-muted hover:text-ink aria-pressed:border-accent aria-pressed:text-accent"
            >
              {item || 'All'}
            </button>
          ))}
        </div>
        <label htmlFor="knowledge-search" className="sr-only">Search knowledge</label>
        <div className="flex items-center gap-2 rounded border border-border bg-canvas px-2.5 py-1.5 focus-within:border-accent">
          <Search aria-hidden="true" className="h-3.5 w-3.5 text-muted" />
          <input
            id="knowledge-search"
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Search notes and commands"
            className="w-full bg-transparent text-sm text-ink placeholder:text-muted focus:outline-none"
          />
        </div>
        <p role="status" className="text-xs text-muted">
          {results.length === 0 ? 'No matching sections.' : `${results.length} matching sections`}
        </p>
        {selected && (
          <>
            <label htmlFor="knowledge-section" className="block text-xs text-muted">Section</label>
            <select
              id="knowledge-section"
              value={selected.id}
              onChange={(event) => setSelectedId(event.target.value)}
              className="w-full rounded border border-border bg-canvas p-2 text-sm text-ink"
            >
              {results.map((section) => (
                <option key={section.id} value={section.id}>{section.title}</option>
              ))}
            </select>
            <article id={selected.id} tabIndex={-1} className="rounded border border-border bg-canvas p-4">
              <h2 className="text-sm font-semibold text-ink">{selected.document}</h2>
              <p className="mt-1 text-xs text-muted">{selected.domain}</p>
              {siblingSections.length > 1 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5 border-b border-border pb-2.5" role="group" aria-label="Document sections">
                  {siblingSections.map((sec) => (
                    <button
                      key={sec.id}
                      type="button"
                      aria-pressed={sec.id === selected.id}
                      onClick={() => setSelectedId(sec.id)}
                      className="rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-ink aria-pressed:border-accent/60 aria-pressed:bg-accent/15 aria-pressed:text-accent"
                    >
                      {sec.title}
                    </button>
                  ))}
                </div>
              )}
              <KnowledgeMarkdown
                section={selected}
                canRun={canRun}
                onRun={onRun}
                onOpenInBuilder={onOpenInBuilder}
              />
            </article>
          </>
        )}
      </section>

      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-border pb-2.5">
          <div className="flex items-center gap-2">
            <StickyNote className="h-4 w-4 text-accent" />
            <h2 className="text-sm font-semibold text-ink">Local Scratchpad</h2>
          </div>
          <div className="flex items-center gap-1.5">
            <CopyButton value={notes} label="Notes" />
            <button
              type="button"
              onClick={() => setNotes('')}
              className="rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:text-ink"
            >
              Clear
            </button>
          </div>
        </div>

        <label htmlFor="osint-scratchpad" className="sr-only">Local scratchpad</label>
        <textarea
          id="osint-scratchpad"
          rows={18}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Record leads and observations. Saved in this browser."
          className="w-full rounded border border-border bg-canvas p-3 font-mono text-xs leading-relaxed text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
        />
      </div>
    </div>
  );
}

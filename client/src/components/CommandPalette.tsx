import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import signatures from '../data/fileSignatures.json';
import { searchPcapFields } from '../lib/apiClient';
import { knowledgeSections, matchesSearch, sectionSearchText } from '../lib/knowledge';
import type { PcapFieldEntry, SendToSubTab, TriageJobSummary, WorkbenchTabId } from '../types/api';
import { SUB_TABS as cryptoTools } from '../views/CryptoMiscView';
import { SUB_TABS as forensicsTools } from '../views/ForensicsView';
import { NAV_ITEMS } from './Sidebar';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  jobs: TriageJobSummary[];
  tsharkInstalled: boolean;
  onSelectTab: (tab: WorkbenchTabId) => void;
  onSelectJob: (jobId: string) => void;
  onOpenTool: (tab: WorkbenchTabId, tool: SendToSubTab, value?: string, label?: string) => void;
  onOpenNote: (id: string, commandIndex?: number) => void;
  onToggleTerminal: () => void;
  onToggleScratchpad: () => void;
  onOpenShortcuts: () => void;
  onRefreshHealth: () => void;
}

interface PaletteItem {
  id: string;
  group: string;
  title: string;
  detail?: string;
  search?: string;
  action: () => void;
}

export function CommandPalette({
  open, onClose, jobs, tsharkInstalled, onSelectTab, onSelectJob, onOpenTool,
  onOpenNote, onToggleTerminal, onToggleScratchpad, onOpenShortcuts, onRefreshHealth,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [fieldResults, setFieldResults] = useState<{ query: string; fields: PcapFieldEntry[] }>();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const term = query.trim();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) {
      setQuery('');
      setSelected(0);
      dialog.showModal();
      inputRef.current?.focus();
    } else if (!open && dialog?.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open || !tsharkInstalled || !term) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void searchPcapFields(term, 25).then(({ fields }) => {
        if (current) setFieldResults({ query: term, fields });
      }).catch(() => {
        if (current) setFieldResults({ query: term, fields: [] });
      });
    }, 150);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [open, term, tsharkInstalled]);

  const items = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    function tools(tab: WorkbenchTabId, entries: { id: SendToSubTab; label: string }[]) {
      return entries.map(({ id, label }) => ({
        id: `tool-${id}`,
        title: label,
        group: 'Tools',
        action: () => onOpenTool(tab, id),
      }));
    }

    return [
      ...NAV_ITEMS.map(({ id, label, subtitle }) => ({
        id: `tab-${id}`, title: label, detail: subtitle, group: 'Workbenches',
        action: () => onSelectTab(id),
      })),
      ...tools('forensics', forensicsTools),
      ...tools('crypto', cryptoTools),
      ...tools('web', [{ id: 'http', label: 'HTTP Repeater' }, { id: 'jwt', label: 'JWT Inspector' }]),
      { id: 'terminal', title: 'Toggle Terminal Drawer', group: 'Actions', action: onToggleTerminal },
      { id: 'handoff', title: 'Toggle Handoff Scratchpad', group: 'Actions', action: onToggleScratchpad },
      { id: 'shortcuts', title: 'Keyboard Shortcuts (?)', group: 'Actions', action: onOpenShortcuts },
      { id: 'health', title: 'Re-probe Local CLI Tools', group: 'Actions', action: onRefreshHealth },
      ...jobs.map((job) => ({
        id: `job-${job.jobId}`, title: job.filename, group: 'Triage Jobs',
        detail: `${job.jobId} · ${job.detectedMime}`, search: job.domainTags.join(' '),
        action: () => { onSelectTab('triage'); onSelectJob(job.jobId); },
      })),
      ...signatures.map((sig) => ({
        id: `signature-${sig.id}`, title: sig.name, group: 'Magic & Base64',
        detail: [sig.hexDisplay, ...sig.b64Prefixes].join(' · '),
        search: [sig.extension, sig.category, sig.hexMagic, sig.asciiMagic, sig.notes, sig.b64WildcardRegex].join(' '),
        action: () => onOpenTool('crypto', 'signatures', '', sig.name),
      })),
      ...knowledgeSections.flatMap((section): PaletteItem[] => [
        {
          id: `note-${section.id}`, title: section.title, group: section.domain,
          detail: section.document, search: sectionSearchText(section),
          action: () => onOpenNote(section.id),
        },
        ...section.commands.map((command, index) => ({
          id: `note-${section.id}-command-${index}`, group: 'Snippets',
          title: command.text.split('\n')[0], detail: section.title,
          search: `${command.language} ${command.text} ${section.domain}`,
          action: () => onOpenNote(section.id, index),
        })),
      ]),
    ];
  }, [open, jobs, onOpenNote, onOpenShortcuts, onOpenTool, onRefreshHealth, onSelectJob, onSelectTab, onToggleScratchpad, onToggleTerminal]);

  const results = items.filter((item) =>
    matchesSearch([item.title, item.detail, item.group, item.search].join(' '), term),
  );
  if (tsharkInstalled && term && fieldResults?.query === term) {
    results.push(...fieldResults.fields.map((field) => ({
      id: `field-${field.field}`, title: field.field, group: 'Wireshark Fields',
      detail: field.name, action: () => onOpenTool('forensics', 'pcap', field.field),
    })));
  }

  const active = Math.min(selected, results.length - 1);
  const activeId = results[active]?.id;

  useEffect(() => {
    if (open && activeId) {
      document.getElementById(`palette-${activeId}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeId]);

  function run(item: PaletteItem | undefined) {
    if (!item) return;
    dialogRef.current?.close();
    onClose();
    item.action();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="palette-label"
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        // The results use aria-activedescendant and stay out of the tab order.
        const next = document.activeElement === inputRef.current ? closeRef.current : inputRef.current;
        if (next) {
          event.preventDefault();
          next.focus();
        }
      }}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="fixed inset-x-0 top-16 m-0 mx-auto w-[min(42rem,calc(100%-2rem))] overflow-hidden rounded-lg border border-border bg-surface text-ink shadow-2xl backdrop:bg-black/70"
    >
      <div>
        <div className="flex items-center gap-2.5 border-b border-border px-3.5 py-2.5">
          <Search aria-hidden="true" className="h-4 w-4 text-accent" />
          <label id="palette-label" htmlFor="palette-search" className="sr-only">Command palette</label>
          <input
            id="palette-search"
            ref={inputRef}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls="palette-results"
            aria-activedescendant={activeId ? `palette-${activeId}` : undefined}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelected(0);
              if (listRef.current) listRef.current.scrollTop = 0;
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const delta = event.key === 'ArrowDown' ? 1 : -1;
                if (results.length) setSelected((active + delta + results.length) % results.length);
              } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                run(results[active]);
              }
            }}
            placeholder="Search workbenches, jobs, fields, and notes"
            className="w-full bg-transparent text-sm text-ink placeholder:text-muted focus:outline-none"
          />
          <button ref={closeRef} type="button" aria-label="Close command palette" onClick={onClose}
            className="rounded p-1 text-muted hover:bg-subtle hover:text-ink">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        <p role="status" className="sr-only">{results.length} results</p>
        {results.length === 0 && <p className="p-6 text-center text-sm text-muted">No matching results.</p>}
        <div ref={listRef} id="palette-results" role="listbox" aria-label="Search results"
          className="max-h-[min(24rem,60vh)] overflow-y-auto p-1.5">
          {results.map((item, index) => (
            <button
              key={item.id}
              id={`palette-${item.id}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={index === active}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(item)}
              className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left hover:bg-subtle aria-selected:bg-subtle"
            >
              <span className="min-w-0">
                <span className="block truncate text-xs font-semibold">{item.title}</span>
                {item.detail && <span className="block truncate text-[11px] text-muted">{item.detail}</span>}
              </span>
              <span className="shrink-0 text-[11px] text-muted">{item.group}</span>
            </button>
          ))}
        </div>
      </div>
    </dialog>
  );
}

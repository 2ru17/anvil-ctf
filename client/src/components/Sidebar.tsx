import {
  Binary,
  FileSearch,
  Globe,
  HardDrive,
  KeyRound,
  Radar,
  ShieldCheck,
  Terminal,
  Workflow,
} from 'lucide-react';
import type { WorkbenchTabId } from '../types/api';

interface SidebarProps {
  activeTab: WorkbenchTabId;
  onSelectTab: (tab: WorkbenchTabId) => void;
  activeFlagCount: number;
  cyberchefInstalled: boolean;
}

export const NAV_ITEMS: {
  id: WorkbenchTabId;
  label: string;
  subtitle: string;
  icon: typeof FileSearch;
}[] = [
  {
    id: 'triage',
    label: 'Triage',
    subtitle: 'Upload, hashes, indicators',
    icon: FileSearch,
  },
  {
    id: 'forensics',
    label: 'Forensics & Stego',
    subtitle: 'Bit-planes, tshark, hex',
    icon: HardDrive,
  },
  {
    id: 'crypto',
    label: 'Crypto & Misc',
    subtitle: 'XOR, Base64, ciphers',
    icon: KeyRound,
  },
  {
    id: 'web',
    label: 'Web Lab',
    subtitle: 'JWT, headers, curl',
    icon: Globe,
  },
  {
    id: 'osint',
    label: 'OSINT & Notes',
    subtitle: 'Knowledge hub, scratch',
    icon: Radar,
  },
  {
    id: 'cyberchef',
    label: 'CyberChef',
    subtitle: 'Embedded offline recipes',
    icon: Binary,
  },
  {
    id: 'cmdbuilder',
    label: 'Command Builder',
    subtitle: 'Pipelines, flags, live --help',
    icon: Workflow,
  },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  activeFlagCount,
  cyberchefInstalled,
}: SidebarProps) {
  return (
    <aside className="flex shrink-0 flex-col border-b md:w-56 md:overflow-y-auto md:border-b-0 md:border-r border-border bg-surface">
      <div className="hidden border-b border-border md:block px-3 py-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
          <Terminal className="h-3.5 w-3.5 text-accent" />
          <span>Workbenches</span>
        </div>
      </div>

      <nav className="flex gap-1 overflow-x-auto p-1 md:block md:flex-1 md:space-y-1 md:overflow-visible md:p-2" aria-label="Primary workbench tabs">
        {NAV_ITEMS.map((item, idx) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={isActive ? "page" : undefined}
              onClick={() => onSelectTab(item.id)}
              className={`tactical-transition group flex shrink-0 items-center md:w-full md:items-start gap-2.5 rounded-md border px-2.5 py-2 text-left ${
                isActive
                  ? 'border-accent/40 bg-subtle text-ink shadow-[inset_2px_0_0_0_#4ADE80]'
                  : 'border-transparent text-muted hover:border-border hover:bg-subtle/60 hover:text-ink'
              }`}
            >
              <Icon
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  isActive ? 'text-accent' : 'text-muted group-hover:text-ink'
                }`}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-xs font-semibold">{item.label}</span>
                  <div className="flex shrink-0 items-center gap-1">
                    {item.id === 'triage' && activeFlagCount > 0 && (
                      <span className="rounded bg-accent/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent">
                        {activeFlagCount}
                      </span>
                    )}
                    {item.id === 'cyberchef' && !cyberchefInstalled && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                        setup
                      </span>
                    )}
                    <kbd className="hidden rounded border border-border/80 bg-canvas px-1 font-mono text-[9px] text-muted/70 md:inline">
                      {idx + 1}
                    </kbd>
                  </div>
                </div>
                <p className="hidden truncate text-[11px] text-muted md:block">{item.subtitle}</p>
              </div>
            </button>
          );
        })}
      </nav>

      <div className="hidden border-t border-border p-3 md:block">
        <div className="rounded border border-border bg-canvas/80 p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-accent">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Offline Boundary</span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-muted">
            Bound strictly to <code className="font-mono text-ink">127.0.0.1</code> with per-boot session tokens.
          </p>
        </div>
      </div>
    </aside>
  );
}

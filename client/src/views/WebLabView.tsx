import { useEffect, useMemo, useState } from 'react';
import { Globe, Key } from 'lucide-react';
import { HttpRepeaterLab } from '../components/web/HttpRepeaterLab';
import { JwtInspectorLab } from '../components/web/JwtInspectorLab';
import { getRelevantSubTabs } from '../lib/triageAdvisor';
import type {
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from '../types/api';

interface WebLabViewProps {
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  incomingPayload: SendToPayload | null;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
  onOpenTriageJob?: (job: TriageJob) => void;
  onRunCommandInTerminal?: (command: string) => void;
}

type WebSubTab = 'http' | 'jwt';

const WEB_SUB_TABS: { id: WebSubTab; label: string; caption: string; icon: typeof Globe }[] = [
  {
    id: 'http',
    label: 'HTTP Repeater',
    caption: 'Send custom HTTP requests through the local Node backend and inspect headers, cookies, and response bodies.',
    icon: Globe,
  },
  {
    id: 'jwt',
    label: 'JWT Inspector',
    caption: 'Decode JWT header and payload claims, audit algorithm security, and crack HS256 secrets offline.',
    icon: Key,
  },
];

export function WebLabView({
  activeJob,
  jobs,
  incomingPayload,
  onSendTo,
  onOpenTriageJob,
  onRunCommandInTerminal,
}: WebLabViewProps) {
  const [subTab, setSubTab] = useState<WebSubTab>('http');
  const relevantSubTabs = useMemo(() => getRelevantSubTabs(activeJob), [activeJob]);
  const activeTabSpec = WEB_SUB_TABS.find((t) => t.id === subTab) ?? WEB_SUB_TABS[0]!;

  useEffect(() => {
    if (incomingPayload?.targetTab !== 'web') return;
    if (incomingPayload.subTab === 'jwt') {
      setSubTab('jwt');
      return;
    }
    if (incomingPayload.subTab === 'http') {
      setSubTab('http');
      return;
    }
    const val = incomingPayload.payload.trim();
    setSubTab(/^https?:\/\//i.test(val) ? 'http' : 'jwt');
  }, [incomingPayload]);

  const routedPayload =
    incomingPayload?.targetTab === 'web' ? incomingPayload.payload : undefined;

  return (
    <div className="space-y-4">
      <div className="space-y-1.5 rounded-lg border border-border bg-surface p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {WEB_SUB_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            const matchesJob = relevantSubTabs.has(tab.id);
            return (
              <button
                key={tab.id}
                type="button"
                title={matchesJob ? 'Matches active triage job' : undefined}
                onClick={() => setSubTab(tab.id)}
                className={`tactical-transition inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${
                  active
                    ? 'border-accent/60 bg-subtle text-accent'
                    : matchesJob
                      ? 'border-accent/30 bg-accent/5 text-ink hover:border-accent/50'
                      : 'border-transparent text-muted hover:border-border hover:bg-canvas/60 hover:text-ink'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
                {matchesJob && (
                  <span
                    aria-label="Matches active job"
                    className="h-1.5 w-1.5 rounded-full bg-accent"
                  />
                )}
              </button>
            );
          })}
        </div>
        <p className="px-1 text-[11px] text-muted">{activeTabSpec.caption}</p>
      </div>

      {subTab === 'http' && (
        <HttpRepeaterLab
          incomingUrl={routedPayload}
          onSendTo={onSendTo}
          onOpenTriageJob={onOpenTriageJob}
          onRunCommandInTerminal={onRunCommandInTerminal}
        />
      )}

      {subTab === 'jwt' && (
        <JwtInspectorLab
          incomingJwt={routedPayload}
          activeJob={activeJob}
          jobs={jobs}
          onSendTo={onSendTo}
          onOpenTriageJob={onOpenTriageJob}
        />
      )}
    </div>
  );
}

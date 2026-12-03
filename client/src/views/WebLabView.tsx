import { useEffect, useState } from 'react';
import { Globe, Key } from 'lucide-react';
import { HttpRepeaterLab } from '../components/web/HttpRepeaterLab';
import { JwtInspectorLab } from '../components/web/JwtInspectorLab';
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
}

type WebSubTab = 'http' | 'jwt';

export function WebLabView({ activeJob, jobs, incomingPayload, onSendTo }: WebLabViewProps) {
  const [subTab, setSubTab] = useState<WebSubTab>('http');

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
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-surface p-2">
        {[
          { id: 'http' as const, label: 'HTTP Repeater', icon: Globe },
          { id: 'jwt' as const, label: 'JWT Inspector', icon: Key },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`tactical-transition inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${
                active
                  ? 'border-accent/60 bg-subtle text-accent'
                  : 'border-transparent text-muted hover:border-border hover:bg-canvas/60 hover:text-ink'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {subTab === 'http' && (
        <HttpRepeaterLab incomingUrl={routedPayload} onSendTo={onSendTo} />
      )}

      {subTab === 'jwt' && (
        <JwtInspectorLab
          incomingJwt={routedPayload}
          activeJob={activeJob}
          jobs={jobs}
        />
      )}
    </div>
  );
}

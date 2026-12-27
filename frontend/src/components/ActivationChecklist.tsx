import React, { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { apiFetch } from '../lib/apiFetch';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();
const DISMISS_KEY = 'eclatale_checklist_dismissed';

interface Step { key: string; label: string; hint: string; href: string; done: boolean }
interface Status { steps: Step[]; doneCount: number; total: number; complete: boolean; next: string | null }

/**
 * The first run checklist on the dashboard. Progress is read from the server (what the person has really done), so
 * it can never drift. Hidden once everything is done, or when the person dismisses it on this browser.
 */
export default function ActivationChecklist({ className = '' }: { className?: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; } });

  useEffect(() => {
    if (hidden) return;
    let live = true;
    (async () => {
      try {
        const res = await apiFetch(`${API_URL}/api/onboarding/status`, { method: 'POST', body: '{}' });
        if (res.ok && live) setStatus(await res.json());
      } catch { /* the checklist is optional, never show an error for it */ }
    })();
    return () => { live = false; };
  }, [hidden]);

  if (hidden || !status || status.complete) return null;
  const pct = Math.round((status.doneCount / status.total) * 100);
  const dismiss = () => { try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* storage can be blocked */ } setHidden(true); };

  return (
    <section className={`card p-5 ${className}`} aria-label="Getting started checklist">
      <div className="flex items-start justify-between gap-3 mb-2">
        <div>
          <h2 className="text-base font-extrabold">Get to your first published post</h2>
          <p className="text-xs text-brand-muted">{status.doneCount} of {status.total} done</p>
        </div>
        <button className="text-xs text-brand-muted underline" onClick={dismiss}>Hide</button>
      </div>
      <div className="h-1.5 rounded-full bg-gray-100 mb-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Checklist progress">
        <div className="h-1.5 rounded-full" style={{ width: `${pct}%`, background: 'linear-gradient(90deg,#7c5cfc,#ec5b9b)' }} />
      </div>
      <ul className="divide-y divide-gray-100">
        {status.steps.map(s => (
          <li key={s.key} className="py-2.5 flex items-center gap-3">
            <span className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${s.done ? 'bg-green-500 text-white' : 'border-2 border-gray-300'}`} aria-hidden="true">{s.done && <Check size={12} />}</span>
            <div className="flex-1 min-w-0">
              <p className={`text-sm font-semibold ${s.done ? 'text-brand-muted line-through' : ''}`}>{s.label}<span className="sr-only">{s.done ? ', done' : ''}</span></p>
              {!s.done && <p className="text-xs text-brand-muted">{s.hint}</p>}
            </div>
            {!s.done && s.key === status.next && <a href={s.href} className="btn-primary !py-1.5 !px-4 text-sm whitespace-nowrap">Start</a>}
          </li>
        ))}
      </ul>
    </section>
  );
}

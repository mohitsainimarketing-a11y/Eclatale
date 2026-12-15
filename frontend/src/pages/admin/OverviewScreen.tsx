import React, { useState } from 'react';
import { useAdminList } from './useAdminList';
import { BarChart } from './charts';
import { State } from './ui';

const DOT: Record<string, string> = { green: 'bg-green-500', amber: 'bg-amber-400', red: 'bg-red-500', unknown: 'bg-gray-300' };
const WORD: Record<string, string> = { green: 'All systems normal', amber: 'Something needs a look', red: 'There is a problem', unknown: 'Status unknown' };

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs font-semibold text-brand-muted uppercase tracking-wide">{label}</p>
      <p className="text-2xl font-extrabold text-brand-dark mt-1">{value}</p>
      {hint && <p className="text-xs text-brand-muted mt-1">{hint}</p>}
    </div>
  );
}

const trio = (t: { d1: number; d7: number; d30: number }) => `${t.d1} today, ${t.d7} in 7 days, ${t.d30} in 30 days`;

export default function OverviewScreen({ goTo }: { goTo: (s: string) => void }) {
  const [days, setDays] = useState(30);
  const o = useAdminList<any>('overview', {});
  const t = useAdminList<any>('trends', { days });
  const h = useAdminList<any>('health', {});
  const series = (k: string) => (t.data?.series || []).map((r: any) => ({ day: r.day, value: r[k] }));

  return (
    <div>
      <button className="card p-3 w-full flex items-center gap-3 mb-4 text-left" onClick={() => goTo('System health')} aria-label="Open system health">
        <span className={`inline-block w-3.5 h-3.5 rounded-full ${DOT[h.data?.overall || 'unknown']}`} aria-hidden="true" />
        <span className="text-sm font-semibold">{h.loading && !h.data ? 'Checking systems...' : WORD[h.data?.overall || 'unknown']}</span>
        <span className="ml-auto text-xs text-brand-muted underline">Details</span>
      </button>

      <State loading={o.loading && !o.data} error={o.error} empty={false} onRetry={o.reload} />
      {o.data && (<>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
          <Stat label="Users" value={o.data.users} hint={`${o.data.signups.d7} new this week, ${o.data.signups.d30} this month`} />
          <Stat label="Active" value={o.data.dau} hint={`today. ${o.data.active.wau} this week, ${o.data.active.mau} this month`} />
          <Stat label="Paying users" value={o.data.payingUsers} hint="Plan is not free. MRR comes in Phase 2." />
          <Stat label="Posts published" value={o.data.postsPublished} hint="Published only, never drafts" />
          <Stat label="Posts created, 7 days" value={o.data.posts.createdThisWeek} />
          <Stat label="Scheduled now" value={o.data.posts.scheduledNow} />
          <Stat label="Failed publishes" value={o.data.failedPublishes.d7} hint={trio(o.data.failedPublishes)} />
          <Stat label="Failed emails" value={o.data.failedEmails.d7} hint={trio(o.data.failedEmails)} />
        </div>
        <p className="text-xs text-brand-muted mb-5">{o.data.note}</p>
      </>)}

      <div className="flex items-center gap-2 mb-3">
        <h3 className="font-bold mr-2">Trends</h3>
        {[7, 30, 90].map(d => <button key={d} onClick={() => setDays(d)} aria-pressed={days === d} className={`px-3 py-1 rounded-lg text-sm border ${days === d ? 'bg-purple-50 font-bold' : ''}`}>{d} days</button>)}
      </div>
      <State loading={t.loading && !t.data} error={t.error} empty={false} onRetry={t.reload} />
      {t.data && (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <BarChart label="Signups" data={series('signups')} />
          <BarChart label="Posts published" color="#14b8a6" data={series('published')} />
          <BarChart label="Page views" color="#6366f1" data={series('views')} />
          <BarChart label="Emails sent" color="#7c5cfc" data={series('emailsSent')} />
          <BarChart label="Emails failed" color="#ef4444" data={series('emailsFailed')} />
        </div>
      )}
    </div>
  );
}

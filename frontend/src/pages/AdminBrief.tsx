import React, { useState } from 'react';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();

interface WeekRow {
  week: string; kind: string; sent: number; opened: number; openRate: number;
  clicks: Record<string, number>; totalClicks: number; draftsCreated: number; postsPublished: number;
  skipWeek: number; fewerStories: number; changeTopics: number;
}

/**
 * Operator view: weekly results for The Monday Brief and the day 14 story
 * email. Uses the backend ADMIN_SECRET, typed here and kept only for this tab.
 */
export default function AdminBrief() {
  const [secret, setSecret] = useState(() => sessionStorage.getItem('eclatale_admin') || '');
  const [rows, setRows] = useState<WeekRow[] | null>(null);
  const [meta, setMeta] = useState<{ unsubscribedTotal: number; note: string } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch(`${API_URL}/api/admin/brief-summary`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ adminSecret: secret }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Request failed');
      sessionStorage.setItem('eclatale_admin', secret);
      setRows(data.weeks); setMeta({ unsubscribedTotal: data.unsubscribedTotal, note: data.note });
    } catch (e: any) {
      setError(e.message);
    }
    setLoading(false);
  };

  const sections = Array.from(new Set((rows || []).flatMap(r => Object.keys(r.clicks)))).sort();

  return (
    <div className="min-h-screen gradient-bg-page px-5 py-10">
      <div className="max-w-5xl mx-auto">
        <h1 className="text-2xl font-extrabold text-brand-dark mb-1">Monday Brief results</h1>
        <p className="text-sm text-brand-muted mb-6">Weekly sends, opens, clicks by section, drafts created and posts published from those drafts.</p>

        <div className="card p-4 mb-6 flex flex-col sm:flex-row gap-3">
          <input type="password" value={secret} onChange={e => setSecret(e.target.value)} placeholder="Admin secret"
            className="input flex-1" autoComplete="off" />
          <button onClick={load} disabled={!secret || loading} className="btn-primary !py-2 !px-5">{loading ? 'Loading...' : 'Load'}</button>
        </div>
        {error && <p className="text-sm text-red-600 mb-4">{error}</p>}

        {rows && (
          <div className="card p-0 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-brand-muted">
                <tr>
                  {['Week', 'Email', 'Sent', 'Opened', 'Clicks', ...sections.map(s => `Clicks: ${s}`), 'Drafts', 'Published', 'Skip', 'Fewer', 'Topics'].map(h =>
                    <th key={h} className="px-3 py-3 font-semibold whitespace-nowrap">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr><td className="px-3 py-4 text-brand-muted" colSpan={11}>Nothing sent yet.</td></tr>}
                {rows.map(r => (
                  <tr key={`${r.week}-${r.kind}`} className="border-t border-[rgba(124,92,252,0.08)]">
                    <td className="px-3 py-3 whitespace-nowrap">{r.week}</td>
                    <td className="px-3 py-3 whitespace-nowrap">{r.kind === 'monday_brief' ? 'Monday Brief' : 'Day 14 story'}</td>
                    <td className="px-3 py-3">{r.sent}</td>
                    <td className="px-3 py-3 whitespace-nowrap">{r.opened} ({r.openRate}%)</td>
                    <td className="px-3 py-3">{r.totalClicks}</td>
                    {sections.map(s => <td key={s} className="px-3 py-3">{r.clicks[s] || 0}</td>)}
                    <td className="px-3 py-3">{r.draftsCreated}</td>
                    <td className="px-3 py-3">{r.postsPublished}</td>
                    <td className="px-3 py-3">{r.skipWeek}</td>
                    <td className="px-3 py-3">{r.fewerStories}</td>
                    <td className="px-3 py-3">{r.changeTopics}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {meta && (
          <p className="text-xs text-brand-muted mt-4">Unsubscribed from the brief in total: {meta.unsubscribedTotal}. {meta.note}</p>
        )}
      </div>
    </div>
  );
}

import React, { useState } from 'react';
import { adminCall, downloadCsv, fmtDate, toCsv } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, State, Table, Td, Th } from './ui';
import { UserDetail } from './UsersScreen';

const BAND: Record<string, { tone: 'green' | 'amber' | 'red' | 'gray'; label: string }> = {
  healthy: { tone: 'green', label: 'Healthy' }, at_risk: { tone: 'amber', label: 'At risk' }, churning: { tone: 'red', label: 'Churning' }, new: { tone: 'gray', label: 'New' },
};

function Person({ id, onBack }: { id: string; onBack: () => void }) { return <UserDetail id={id} onBack={onBack} />; }

export function UserHealthScreen() {
  const [band, setBand] = useState(''); const [open, setOpen] = useState('');
  const { data, loading, error, reload } = useAdminList<any>('health-overview', { band });
  if (open) return <Person id={open} onBack={() => setOpen('')} />;
  return (
    <div>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {data && (<>
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-3">
          {(['healthy', 'at_risk', 'churning', 'new'] as const).map(b => (
            <button key={b} onClick={() => setBand(band === b ? '' : b)} aria-pressed={band === b} className={`card p-4 text-left ${band === b ? 'ring-2 ring-purple-400' : ''}`}>
              <p className="text-xs font-semibold text-brand-muted uppercase">{BAND[b].label}</p><p className="text-2xl font-extrabold">{data.bands[b]}</p></button>))}
          <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase">Paying and churning</p><p className="text-2xl font-extrabold">{data.paidChurning}</p></div>
        </div>
        <p className="text-xs text-brand-muted mb-1">{data.note}{band ? ' Click the card again to clear the filter.' : ' Click a card to filter.'}</p>
        <p className="text-xs text-brand-muted mb-3">{data.trackingSince
          ? `App opens have been counted since ${fmtDate(data.trackingSince)}. Earlier days are estimated from posts and sign ins, so early counts run low.`
          : 'App opens are not being counted yet. Counts are estimated from posts and sign ins.'}</p>
        {data.people.length === 0 ? <p className="text-sm text-brand-muted">Nobody in this group.</p> :
          <Table><thead><tr><Th>Person</Th><Th>Plan</Th><Th>Score</Th><Th>Opened app, last 14 days</Th><Th>Group</Th><Th>Why</Th></tr></thead>
            <tbody>{data.people.map((p: any) => (
              <tr key={p.id}><Td><button className="underline" onClick={() => setOpen(p.id)}>{p.email}</button></Td><Td>{p.tier}</Td><Td>{p.score}</Td><Td>{p.activeDays14} of 14 days</Td>
                <Td><Badge tone={BAND[p.band].tone}>{BAND[p.band].label}</Badge></Td><Td>{p.reasons.join('. ') || 'Nothing flagged'}</Td></tr>))}</tbody></Table>}
      </>)}
    </div>
  );
}

export function SegmentsScreen() {
  const [key, setKey] = useState(''); const [open, setOpen] = useState(''); const [err, setErr] = useState('');
  const sum = useAdminList<any>('segments-summary', {});
  const mem = useAdminList<any>('segment-members', { key });
  if (open) return <Person id={open} onBack={() => setOpen('')} />;
  const exportCsv = async () => {
    setErr('');
    try { const all = await adminCall<any>('segment-members', { key, export: true }); downloadCsv(`eclatale-${key}.csv`, toCsv(all.members, ['email', 'tier', 'health', 'inactiveDays', 'published30', 'createdAt'])); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div>
      <State loading={sum.loading && !sum.data} error={sum.error} empty={false} onRetry={sum.reload} />
      {sum.data && (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4">
          {sum.data.segments.map((s: any) => (
            <button key={s.key} onClick={() => setKey(key === s.key ? '' : s.key)} aria-pressed={key === s.key} className={`card p-4 text-left ${key === s.key ? 'ring-2 ring-purple-400' : ''}`}>
              <p className="text-2xl font-extrabold">{s.count}</p><p className="font-semibold text-sm">{s.label}</p><p className="text-xs text-brand-muted mt-1">{s.help}</p></button>))}
        </div>)}
      {key && (<>
        <State loading={mem.loading && !mem.data} error={mem.error} empty={false} onRetry={mem.reload} />
        {mem.data && (<>
          <div className="flex items-center mb-2"><h3 className="font-bold flex-1">{mem.data.label}: {mem.data.count}</h3>
            {mem.data.count > 0 && <button className="btn-secondary" onClick={exportCsv}>Export CSV (logged)</button>}</div>
          {err && <p className="text-red-600 text-sm mb-2" role="alert">{err}</p>}
          {mem.data.truncated && <p className="text-xs text-amber-800 mb-2">Showing the first 500. The export has the same limit.</p>}
          {mem.data.count === 0 ? <p className="text-sm text-brand-muted">Nobody right now.</p> :
            <Table><thead><tr><Th>Person</Th><Th>Plan</Th><Th>Health</Th><Th>Inactive days</Th><Th>Published, 30 days</Th></tr></thead>
              <tbody>{mem.data.members.map((m: any) => <tr key={m.id}><Td><button className="underline" onClick={() => setOpen(m.id)}>{m.email}</button></Td><Td>{m.tier}</Td><Td>{m.health}</Td><Td>{m.inactiveDays ?? 'Never'}</Td><Td>{m.published30}</Td></tr>)}</tbody></Table>}
        </>)}
      </>)}
    </div>
  );
}

const shade = (pct: number) => ({ background: `rgba(124,92,252,${Math.min(0.85, pct / 100 * 0.85 + (pct > 0 ? 0.08 : 0))})`, color: pct > 45 ? '#fff' : undefined });

export function CohortsScreen() {
  const [weeks, setWeeks] = useState(8);
  const { data, loading, error, reload } = useAdminList<any>('cohorts', { weeks });
  const cohorts: any[] = data?.cohorts || [];
  const maxWeek = cohorts.reduce((m, c) => Math.max(m, c.retention.length - 1), 0);
  return (
    <div>
      <div className="flex items-center gap-2 mb-3">{[4, 8, 12, 26].map(w => <button key={w} onClick={() => setWeeks(w)} aria-pressed={weeks === w} className={`px-3 py-1.5 rounded-lg text-sm border ${weeks === w ? 'bg-purple-50 font-bold' : ''}`}>{w} weeks</button>)}</div>
      <State loading={loading && !data} error={error} empty={!loading && !error && cohorts.length === 0} onRetry={reload} />
      {cohorts.length > 0 && (<>
        <h3 className="font-bold mb-2">Weekly retention by signup week</h3>
        <div className="overflow-x-auto mb-5"><table className="text-sm border-separate border-spacing-1">
          <thead><tr><th className="text-left pr-3">Signed up</th><th className="pr-3">People</th>{Array.from({ length: maxWeek + 1 }, (_, k) => <th key={k} className="px-2 font-semibold text-brand-muted">Week {k}</th>)}</tr></thead>
          <tbody>{cohorts.map(c => (
            <tr key={c.cohort}><td className="pr-3 whitespace-nowrap">{new Date(c.cohort + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</td><td className="pr-3 text-center">{c.size}</td>
              {Array.from({ length: maxWeek + 1 }, (_, k) => { const r = c.retention[k]; return r ? <td key={k} className="text-center rounded px-3 py-1" style={shade(r.pct)} title={`${r.active} of ${c.size}`}>{r.pct}%</td> : <td key={k} />; })}</tr>))}</tbody></table></div>
        <h3 className="font-bold mb-2">How far each signup week got</h3>
        <Table><thead><tr><Th>Signed up</Th><Th>People</Th><Th>Made a post</Th><Th>Connected LinkedIn</Th><Th>Published</Th><Th>Paying</Th></tr></thead>
          <tbody>{cohorts.map(c => { const p = (n: number) => `${n} (${c.size ? Math.round((n / c.size) * 100) : 0}%)`; return (
            <tr key={c.cohort}><Td>{c.cohort}</Td><Td>{c.size}</Td><Td>{p(c.stages.createdPost)}</Td><Td>{p(c.stages.connected)}</Td><Td>{p(c.stages.published)}</Td><Td>{p(c.stages.paid)}</Td></tr>); })}</tbody></Table>
        <p className="text-xs text-brand-muted mt-3">{data.note} Small groups swing a lot, so read percentages with the people counts beside them.</p>
      </>)}
    </div>
  );
}

import React, { useState } from 'react';
import { adminCall, downloadCsv, fmtDate, toCsv } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, State, Table, Td, Th } from './ui';
import { UserDetail } from './UsersScreen';
import NightlyStatus from './NightlyStatus';

const BAND_COLOR: Record<string, string> = { healthy: '#10b981', at_risk: '#f59e0b', churning: '#ef4444', new: '#9ca3af' };

/** People per band per day, stacked. Fewer than 2 days of snapshots is not a trend, so it says so. */
function BandBars({ series }: { series: any[] }) {
  const H = 90; const max = Math.max(1, ...series.map(d => d.healthy + d.at_risk + d.churning + d.new)); const w = 100 / Math.max(1, series.length);
  if (series.length < 2) return <p className="text-sm text-brand-muted py-4">A trend needs at least 2 nightly snapshots. {series.length === 1 ? 'There is 1 so far.' : 'There are none yet.'}</p>;
  const last = series[series.length - 1];
  return (
    <figure>
      <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" className="w-full" style={{ height: H }} role="img" aria-label={`People by health group over ${series.length} days. Latest: ${last.healthy} healthy, ${last.at_risk} at risk, ${last.churning} churning, ${last.new} new.`}>
        {series.map((d, i) => { let y = H; return (<g key={d.day}><title>{`${d.day}: ${d.healthy} healthy, ${d.at_risk} at risk, ${d.churning} churning, ${d.new} new`}</title>
          {(['healthy', 'at_risk', 'churning', 'new'] as const).map(b => { const h = (d[b] / max) * (H - 4); y -= h; return <rect key={b} x={i * w + w * 0.1} width={w * 0.8} y={y} height={h} fill={BAND_COLOR[b]} />; })}</g>); })}
      </svg>
      <figcaption className="flex items-center justify-between text-[10px] text-brand-muted mt-1"><span>{series[0].day.slice(5)}</span>
        <span className="flex gap-3">{(['healthy', 'at_risk', 'churning', 'new'] as const).map(b => <span key={b}><span style={{ color: BAND_COLOR[b] }}>&#9632;</span> {BAND[b].label}</span>)}</span><span>{last.day.slice(5)}</span></figcaption>
    </figure>
  );
}

function Spark({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return null;
  const max = Math.max(1, ...values), W = 100, H = 22;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * W},${H - 2 - (v / max) * (H - 4)}`).join(' ');
  return <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full mt-2" style={{ height: H }} role="img" aria-label={`${label}: ${values[0]} then ${values[values.length - 1]} over ${values.length} days`}><polyline fill="none" stroke="#7c5cfc" strokeWidth="1.5" vectorEffect="non-scaling-stroke" points={pts} /></svg>;
}

const BAND: Record<string, { tone: 'green' | 'amber' | 'red' | 'gray'; label: string }> = {
  healthy: { tone: 'green', label: 'Healthy' }, at_risk: { tone: 'amber', label: 'At risk' }, churning: { tone: 'red', label: 'Churning' }, new: { tone: 'gray', label: 'New' },
};

function Person({ id, onBack }: { id: string; onBack: () => void }) { return <UserDetail id={id} onBack={onBack} />; }

export function UserHealthScreen() {
  const [band, setBand] = useState(''); const [open, setOpen] = useState('');
  const [days, setDays] = useState(30); const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('health-overview', { band, rev });
  const trend = useAdminList<any>('health-trend', { days, rev });
  if (open) return <Person id={open} onBack={() => setOpen('')} />;
  return (
    <div>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {data && (<>
        <NightlyStatus lastRun={trend.data?.lastRun ?? null} onDone={() => setRev(r => r + 1)} />
        <div className="card p-4 mb-3">
          <div className="flex items-center justify-between gap-2 mb-2"><h3 className="font-bold">People by health group, day by day</h3>
            <select className="input !py-1.5 text-sm" value={days} onChange={e => setDays(Number(e.target.value))} aria-label="Trend period"><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={180}>Last 180 days</option></select></div>
          {trend.error ? <p className="text-sm text-red-600" role="alert">{trend.error}</p> : <BandBars series={trend.data?.series || []} />}
        </div>
        {trend.data && trend.data.previous && (
          <div className="card p-4 mb-3">
            <h3 className="font-bold mb-1">Slipped into churning since {fmtDate(trend.data.previous)}</h3>
            {trend.data.movers.length === 0 ? <p className="text-sm text-brand-muted">Nobody moved from healthy or at risk into churning in that time.</p> : (
              <ul className="divide-y divide-gray-100 text-sm">{trend.data.movers.map((m: any) => (
                <li key={m.userId} className="py-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <button className="underline" onClick={() => setOpen(m.userId)}>{m.email}</button><span className="text-brand-muted">{m.tier}</span>
                  <Badge tone={BAND[m.from].tone}>{BAND[m.from].label}</Badge><span>now scores {m.score}</span><span className="text-brand-muted">{(m.reasons || []).join('. ')}</span></li>))}</ul>)}
          </div>)}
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
  const [rev, setRev] = useState(0);
  const sum = useAdminList<any>('segments-summary', { rev });
  const mem = useAdminList<any>('segment-members', { key, rev });
  const [bar, setBar] = useState(''); const [barMsg, setBarMsg] = useState(''); const [barBusy, setBarBusy] = useState(false);
  React.useEffect(() => { if (sum.data?.config) setBar(String(sum.data.config.heavyEditorMin)); }, [sum.data?.config?.heavyEditorMin]);
  if (open) return <Person id={open} onBack={() => setOpen('')} />;
  const saveBar = async () => {
    setBarBusy(true); setBarMsg('');
    try { await adminCall('heavy-editor-min-set', { min: bar }); setBarMsg('Saved and logged.'); setRev(r => r + 1); } catch (e: any) { setBarMsg(e.message); }
    setBarBusy(false);
  };
  const exportCsv = async () => {
    setErr('');
    try { const all = await adminCall<any>('segment-members', { key, export: true }); downloadCsv(`eclatale-${key}.csv`, toCsv(all.members, ['email', 'tier', 'health', 'inactiveDays', 'published30', 'createdAt'])); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div>
      <State loading={sum.loading && !sum.data} error={sum.error} empty={false} onRetry={sum.reload} />
      {sum.data && (<>
        <div className="card p-4 mb-3">
          <h3 className="font-bold mb-1">Heavy editor bar</h3>
          <p className="text-xs text-brand-muted mb-2">Someone counts as a heavy editor once they have published this many posts in 30 days where more than 40 percent of the words were changed from the AI draft.</p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-sm" htmlFor="heavy-bar">Posts needed</label>
            <input id="heavy-bar" className="input !w-20 !py-1.5" inputMode="numeric" value={bar} onChange={e => { setBar(e.target.value); setBarMsg(''); }} aria-label="Heavy edits needed in 30 days" />
            <button className="btn-primary !py-1.5 !px-4 text-sm" disabled={barBusy || bar === String(sum.data.config.heavyEditorMin)} onClick={saveBar}>{barBusy ? 'Saving...' : 'Save'}</button>
            {barMsg && <span className={`text-sm ${barMsg.startsWith('Saved') ? 'text-green-700' : 'text-red-600'}`} role="status">{barMsg}</span>}
          </div>
        </div>
        <p className="text-xs text-brand-muted mb-3">{sum.data.trendFrom ? `Trend lines show the last 30 days, counted nightly since ${sum.data.trendFrom}.` : 'Trend lines appear after the first nightly run.'}</p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4">
          {sum.data.segments.map((s: any) => (
            <button key={s.key} onClick={() => setKey(key === s.key ? '' : s.key)} aria-pressed={key === s.key} className={`card p-4 text-left ${key === s.key ? 'ring-2 ring-purple-400' : ''}`}>
              <p className="text-2xl font-extrabold">{s.count}</p><p className="font-semibold text-sm">{s.label}</p><p className="text-xs text-brand-muted mt-1">{s.help}</p>
              <Spark values={sum.data.trend?.[s.key] || []} label={`${s.label} per day`} /></button>))}
        </div></>)}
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
  const [weeks, setWeeks] = useState(8); const [metric, setMetric] = useState('posted');
  const { data, loading, error, reload } = useAdminList<any>('cohorts', { weeks, metric });
  const cohorts: any[] = data?.cohorts || [];
  const maxWeek = cohorts.reduce((m, c) => Math.max(m, c.retention.length - 1), 0);
  const METRICS: [string, string][] = [['posted', 'Made a post'], ['app', 'Opened the app'], ['published', 'Published to LinkedIn']];
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-2">{[4, 8, 12, 26].map(w => <button key={w} onClick={() => setWeeks(w)} aria-pressed={weeks === w} className={`px-3 py-1.5 rounded-lg text-sm border ${weeks === w ? 'bg-purple-50 font-bold' : ''}`}>{w} weeks</button>)}</div>
      <div className="flex flex-wrap items-center gap-2 mb-3"><span className="text-sm text-brand-muted">Active means:</span>
        {METRICS.map(([k, l]) => <button key={k} onClick={() => setMetric(k)} aria-pressed={metric === k} className={`px-3 py-1.5 rounded-lg text-sm border ${metric === k ? 'bg-purple-50 font-bold' : ''}`}>{l}</button>)}</div>
      {data && <p className="text-xs text-brand-muted mb-3">{data.source === 'stored' ? `Stored numbers, rebuilt ${fmtDate(data.builtAt)}.` : 'Live numbers. The stored weekly table fills in after the first nightly run.'}
        {data.metric !== data.metricApplied && ` Showing made a post for now, because "${METRICS.find(m => m[0] === data.metric)?.[1]}" needs the stored table.`}</p>}
      <State loading={loading && !data} error={error} empty={!loading && !error && cohorts.length === 0} onRetry={reload} />
      {cohorts.length > 0 && (<>
        <h3 className="font-bold mb-2">Weekly retention by signup week</h3>
        <div className="overflow-x-auto mb-5"><table className="text-sm border-separate border-spacing-1">
          <thead><tr><th className="text-left pr-3">Signed up</th><th className="pr-3">People</th>{Array.from({ length: maxWeek + 1 }, (_, k) => <th key={k} className="px-2 font-semibold text-brand-muted">Week {k}</th>)}</tr></thead>
          <tbody>{cohorts.map(c => (
            <tr key={c.cohort}><td className="pr-3 whitespace-nowrap">{new Date(c.cohort + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</td><td className="pr-3 text-center">{c.size}</td>
              {Array.from({ length: maxWeek + 1 }, (_, k) => { const r = c.retention[k]; return r ? <td key={k} className="text-center rounded px-3 py-1" style={{ ...shade(r.pct), ...(r.estimated ? { outline: '1px dashed #6b7280', fontStyle: 'italic' } : {}) }} title={`${r.active} of ${c.size}${r.estimated ? ', estimated from posts and sign ins' : ''}`}>{r.pct}%{r.estimated ? '*' : ''}</td> : <td key={k} />; })}</tr>))}</tbody></table></div>
        {data.cohorts.some((c: any) => c.retention.some((r: any) => r.estimated)) && <p className="text-xs text-brand-muted -mt-3 mb-4">* Estimated. App opens were not recorded for these weeks, so they are built from posts and sign ins and run low.</p>}
        <h3 className="font-bold mb-2">How far each signup week got</h3>
        <Table><thead><tr><Th>Signed up</Th><Th>People</Th><Th>Made a post</Th><Th>Connected LinkedIn</Th><Th>Published</Th><Th>Paying</Th></tr></thead>
          <tbody>{cohorts.map(c => { const p = (n: number) => `${n} (${c.size ? Math.round((n / c.size) * 100) : 0}%)`; return (
            <tr key={c.cohort}><Td>{c.cohort}</Td><Td>{c.size}</Td><Td>{p(c.stages.createdPost)}</Td><Td>{p(c.stages.connected)}</Td><Td>{p(c.stages.published)}</Td><Td>{p(c.stages.paid)}</Td></tr>); })}</tbody></Table>
        <p className="text-xs text-brand-muted mt-3">{data.note} Small groups swing a lot, so read percentages with the people counts beside them.</p>
      </>)}
    </div>
  );
}

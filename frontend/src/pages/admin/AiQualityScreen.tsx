import React, { useState } from 'react';
import { useAdminList } from './useAdminList';
import { Badge, State, Table, Td, Th } from './ui';
import NightlyStatus from './NightlyStatus';

const PURPLE = '#7c5cfc', GREEN = '#10b981', AMBER = '#f59e0b';
const short = (d: string) => d.slice(5);
const rate = (v: number | null) => (v === null ? null : `${v}%`);
const NOT_ENOUGH = <span className="text-brand-muted">Not enough data</span>;

/** Weekly percentages as lines. A week without enough behind it is a gap, never a zero. */
function Lines({ series, lines, title }: { series: any[]; lines: { key: string; label: string; color: string }[]; title: string }) {
  const W = 300, H = 110, pad = 8;
  const x = (i: number) => pad + (series.length <= 1 ? (W - 2 * pad) / 2 : (i / (series.length - 1)) * (W - 2 * pad));
  const y = (v: number) => pad + ((100 - v) / 100) * (H - 2 * pad);
  const any = series.some(s => lines.some(l => s[l.key] !== null));
  return (
    <figure className="card p-3">
      <figcaption className="text-xs font-semibold text-brand-muted uppercase mb-1">{title}</figcaption>
      {!any ? <p className="text-sm text-brand-muted py-6">Not enough data in this period yet.</p> : (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: H }} role="img" aria-label={`${title}, ${series.length} weeks. ${lines.map(l => `${l.label} latest ${series.filter(s => s[l.key] !== null).slice(-1)[0]?.[l.key] ?? 'none'} percent`).join(', ')}.`}>
          {[0, 50, 100].map(g => <g key={g}><line x1={pad} x2={W - pad} y1={y(g)} y2={y(g)} stroke="#e5e7eb" strokeDasharray="3 3" /><text x={W - pad} y={y(g) - 2} fontSize="8" textAnchor="end" fill="#9ca3af">{g}%</text></g>)}
          {lines.map(l => {
            const pts = series.map((s, i) => ({ s, i })).filter(p => p.s[l.key] !== null);
            return (<g key={l.key}>
              {pts.slice(1).map((p, j) => pts[j].i === p.i - 1 ? <line key={p.i} x1={x(pts[j].i)} y1={y(pts[j].s[l.key])} x2={x(p.i)} y2={y(p.s[l.key])} stroke={l.color} strokeWidth="1.5" /> : null)}
              {pts.map(p => <circle key={p.i} cx={x(p.i)} cy={y(p.s[l.key])} r="3" fill={l.color}><title>{`Week of ${p.s.week}: ${l.label} ${p.s[l.key]}%`}</title></circle>)}
            </g>);
          })}
        </svg>
      )}
      <div className="flex items-center justify-between text-[10px] text-brand-muted mt-1">
        <span>{series[0] ? short(series[0].week) : ''}</span>
        <span className="flex gap-3">{lines.map(l => <span key={l.key}><span style={{ color: l.color }}>&#9632;</span> {l.label}</span>)}</span>
        <span>{series.length ? short(series[series.length - 1].week) : ''}</span>
      </div>
    </figure>
  );
}

function Kpi({ label, value, hint }: { label: string; value: React.ReactNode; hint: string }) {
  return <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase">{label}</p><p className="text-2xl font-extrabold text-brand-dark">{value}</p><p className="text-xs text-brand-muted mt-1">{hint}</p></div>;
}

export default function AiQualityScreen() {
  const [weeks, setWeeks] = useState(13); const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('ai-quality', { weeks, rev });
  const t = data?.totals;
  return (
    <div>
      <div className="flex items-center gap-3 mb-2">
        <select className="input" value={weeks} onChange={e => setWeeks(Number(e.target.value))} aria-label="Period"><option value={8}>Last 8 weeks</option><option value={13}>Last 13 weeks</option><option value={26}>Last 26 weeks</option></select>
      </div>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {data && (<>
        <NightlyStatus lastRun={data.lastRun} onDone={() => setRev(r => r + 1)} />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
          <Kpi label="Drafts rated useful" value={rate(t.thumbsUpRate) ?? NOT_ENOUGH} hint={`${t.thumbsUp} up of ${t.rated} rated`} />
          <Kpi label="Heavy edits" value={rate(t.heavyEditRate) ?? NOT_ENOUGH} hint={`${t.heavyEdits} of ${t.measured} measured posts changed more than ${data.heavyEditPct} percent`} />
          <Kpi label="Drafts published in 7 days" value={rate(t.publishThroughRate) ?? NOT_ENOUGH} hint={`${t.published7d} of ${t.drafts} AI drafts`} />
          <Kpi label="AI cost per published post" value={t.costPerPublished === null ? NOT_ENOUGH : `$${t.costPerPublished.toFixed(2)}`} hint={`$${t.costUsd.toFixed(2)} spent, ${t.published} posts published`} />
        </div>
        <div className="grid lg:grid-cols-2 gap-3 mb-4">
          <Lines title="Drafts rated useful, by week" series={data.series} lines={[{ key: 'thumbsUpRate', label: 'Thumbs up', color: GREEN }]} />
          <Lines title="Editing and publishing, by week" series={data.series} lines={[{ key: 'heavyEditRate', label: 'Heavy edits', color: AMBER }, { key: 'publishThroughRate', label: 'Published in 7 days', color: PURPLE }]} />
        </div>
        {data.series.length === 0 ? <p className="text-sm text-brand-muted">No weeks stored yet. They appear after the first nightly run.</p> : (
          <Table><thead><tr><Th>Week of</Th><Th>AI drafts</Th><Th>Rated useful</Th><Th>Heavy edits</Th><Th>Avg words changed</Th><Th>Published in 7 days</Th><Th>Cost per published post</Th></tr></thead>
            <tbody>{[...data.series].reverse().map((w: any) => (
              <tr key={w.week}><Td>{w.week}{w.maturing && <> <Badge tone="gray">Still maturing</Badge></>}</Td><Td>{w.drafts}</Td>
                <Td>{rate(w.thumbsUpRate) ?? <>{NOT_ENOUGH} <span className="text-xs text-brand-muted">({w.rated})</span></>}</Td>
                <Td>{rate(w.heavyEditRate) ?? <>{NOT_ENOUGH} <span className="text-xs text-brand-muted">({w.measured})</span></>}</Td>
                <Td>{w.avgEditRatio === null ? 'None measured' : `${w.avgEditRatio}%`}</Td>
                <Td>{rate(w.publishThroughRate) ?? <>{NOT_ENOUGH} <span className="text-xs text-brand-muted">({w.drafts})</span></>}</Td>
                <Td>{w.costPerPublished === null ? 'No posts' : `$${w.costPerPublished.toFixed(2)}`}</Td></tr>))}</tbody></Table>)}
        <p className="text-xs text-brand-muted mt-3">{data.note} The current and last week are still maturing, because drafts need up to 7 days to be published. Numbers in brackets show how many are behind a rate.</p>
      </>)}
    </div>
  );
}

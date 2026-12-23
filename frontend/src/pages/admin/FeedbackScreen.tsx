import React, { useState } from 'react';
import { adminCall, fmtDate } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, State } from './ui';

const GREEN = '#10b981', RED = '#ef4444', PURPLE = '#7c5cfc';
const short = (d: string) => d.slice(5);

/** NPS per week as dots on a -100 to 100 scale. A dot grows with the number of answers, and weeks with none are left blank. */
function NpsTrend({ weeks }: { weeks: { week: string; n: number; nps: number | null }[] }) {
  const W = 300, H = 110, pad = 8;
  const x = (i: number) => pad + (weeks.length <= 1 ? (W - 2 * pad) / 2 : (i / (weeks.length - 1)) * (W - 2 * pad));
  const y = (v: number) => pad + ((100 - v) / 200) * (H - 2 * pad);
  const pts = weeks.map((w, i) => ({ ...w, cx: x(i), cy: w.nps === null ? 0 : y(w.nps) })).filter(p => p.n > 0 && p.nps !== null);
  return (
    <figure className="card p-3">
      <figcaption className="text-xs font-semibold text-brand-muted uppercase mb-1">NPS by week</figcaption>
      {pts.length === 0 ? <p className="text-sm text-brand-muted py-6">No answers in this period yet.</p> : (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: H }} role="img" aria-label={`NPS by week. ${pts.length} weeks have answers. Latest ${pts[pts.length - 1].nps}.`}>
          <line x1={pad} x2={W - pad} y1={y(0)} y2={y(0)} stroke="#d1d5db" strokeDasharray="3 3" />
          <text x={W - pad} y={y(0) - 3} fontSize="8" textAnchor="end" fill="#9ca3af">0</text>
          <text x={W - pad} y={y(100) + 8} fontSize="8" textAnchor="end" fill="#9ca3af">100</text>
          <text x={W - pad} y={y(-100) - 2} fontSize="8" textAnchor="end" fill="#9ca3af">-100</text>
          {pts.length > 1 && <polyline fill="none" stroke={PURPLE} strokeWidth="1.5" points={pts.map(p => `${p.cx},${p.cy}`).join(' ')} />}
          {pts.map(p => <circle key={p.week} cx={p.cx} cy={p.cy} r={3 + Math.min(p.n, 10) / 2} fill={PURPLE}><title>{`Week of ${p.week}: NPS ${p.nps} from ${p.n} answer${p.n === 1 ? '' : 's'}`}</title></circle>)}
        </svg>
      )}
      <div className="flex justify-between text-[10px] text-brand-muted mt-1"><span>{weeks[0] ? short(weeks[0].week) : ''}</span><span>{weeks.length ? short(weeks[weeks.length - 1].week) : ''}</span></div>
    </figure>
  );
}

/** Thumbs per week, up in green on top of down in red. */
function ThumbsBars({ weeks }: { weeks: { week: string; up: number; down: number }[] }) {
  const H = 90; const max = Math.max(1, ...weeks.map(w => w.up + w.down)); const w = 100 / Math.max(1, weeks.length);
  const total = weeks.reduce((a, d) => a + d.up + d.down, 0);
  return (
    <figure className="card p-3">
      <figcaption className="flex items-baseline justify-between mb-1"><span className="text-xs font-semibold text-brand-muted uppercase">Draft ratings by week</span><span className="text-sm font-extrabold">{total}</span></figcaption>
      {total === 0 ? <p className="text-sm text-brand-muted py-6">No ratings in this period yet.</p> : (
        <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" className="w-full" style={{ height: H }} role="img" aria-label={`Draft ratings by week: ${total} in total`}>
          {weeks.map((d, i) => { const hu = (d.up / max) * (H - 4), hd = (d.down / max) * (H - 4);
            return (<g key={d.week}><title>{`Week of ${d.week}: ${d.up} up, ${d.down} down`}</title>
              <rect x={i * w + w * 0.12} width={w * 0.76} y={H - hd} height={hd} fill={RED} />
              <rect x={i * w + w * 0.12} width={w * 0.76} y={H - hd - hu} height={hu} fill={GREEN} /></g>); })}
        </svg>
      )}
      <div className="flex items-center justify-between text-[10px] text-brand-muted mt-1">
        <span>{weeks[0] ? short(weeks[0].week) : ''}</span>
        <span className="flex gap-3"><span><span style={{ color: GREEN }}>&#9632;</span> Up</span><span><span style={{ color: RED }}>&#9632;</span> Down</span></span>
        <span>{weeks.length ? short(weeks[weeks.length - 1].week) : ''}</span>
      </div>
    </figure>
  );
}

function Kpi({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase">{label}</p><p className="text-2xl font-extrabold text-brand-dark">{value}</p>{hint && <p className="text-xs text-brand-muted mt-1">{hint}</p>}</div>;
}

function Themes({ run, onDone }: { run: any; onDone: () => void }) {
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const refresh = async () => { setBusy(true); setErr(''); try { await adminCall('feedback-themes-refresh'); onDone(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  return (
    <div className="card p-4 mb-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h3 className="font-bold">What people are saying</h3>
        <button className="btn-primary !py-1.5 !px-4 text-sm" disabled={busy} onClick={refresh}>{busy ? 'Reading comments...' : run ? 'Refresh themes' : 'Find themes'}</button>
      </div>
      {err && <p className="text-sm text-red-600 mb-2" role="alert">{err}</p>}
      {!run ? <p className="text-sm text-brand-muted">No summary yet. Press the button once there are at least 3 comments or reasons. It reads up to 200 recent ones with a small AI model, which costs a fraction of a cent.</p> : (
        <>
          <p className="text-xs text-brand-muted mb-2">Built {fmtDate(run.created_at)} from {run.comment_count} comments. The AI groups them, the counts are worked out by us.</p>
          {run.summary && <p className="text-sm mb-3 whitespace-pre-wrap">{run.summary}</p>}
          <ul className="space-y-2">
            {(run.themes || []).map((t: any) => (
              <li key={t.label} className="border border-gray-100 rounded-lg p-3">
                <div className="flex items-center justify-between gap-2"><span className="font-semibold text-sm">{t.label}</span><Badge tone="gray">{t.count} {t.count === 1 ? 'comment' : 'comments'}</Badge></div>
                {t.summary && <p className="text-sm text-brand-muted mt-1 whitespace-pre-wrap">{t.summary}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const KINDS = [['all', 'All comments'], ['down', 'Thumbs down'], ['up', 'Thumbs up'], ['nps', 'NPS answers']] as const;

function CommentList({ rev }: { rev: number }) {
  const [kind, setKind] = useState<string>('all');
  const { data, loading, error, reload } = useAdminList<any>('feedback-list', { kind, rev });
  const npsTone = (s: number) => (s >= 9 ? 'green' : s >= 7 ? 'gray' : 'red') as 'green' | 'gray' | 'red';
  return (
    <div className="card p-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h3 className="font-bold">Comments</h3>
        <select className="input !py-1.5 text-sm" value={kind} onChange={e => setKind(e.target.value)} aria-label="Filter comments">{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </div>
      <State loading={loading && !data} error={error} empty={!!data && data.items.length === 0} onRetry={reload} />
      <ul className="space-y-3">
        {(data?.items || []).map((i: any) => (
          <li key={i.key} className="border-t border-gray-100 pt-3 first:border-0 first:pt-0">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              {i.kind === 'nps' ? <Badge tone={npsTone(i.score)}>NPS {i.score}</Badge> : <Badge tone={i.rating === 'up' ? 'green' : 'red'}>{i.rating === 'up' ? 'Thumbs up' : 'Thumbs down'}</Badge>}
              {i.tagLabel && <Badge tone="gray">{i.tagLabel}</Badge>}
              {i.theme && <Badge tone="amber">{i.theme}</Badge>}
            </div>
            {i.text && <p className="text-sm whitespace-pre-wrap">{i.text}</p>}
            <p className="text-xs text-brand-muted mt-1">{i.email || 'Deleted account'}, {fmtDate(i.at)}{i.surface ? `, from the ${i.surface}` : ''}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function FeedbackScreen() {
  const [days, setDays] = useState(90); const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('feedback-overview', { days, rev });
  const n = data?.nps;
  return (
    <div>
      <div className="flex items-center gap-3 mb-3">
        <select className="input" value={days} onChange={e => setDays(Number(e.target.value))} aria-label="Period"><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={180}>Last 180 days</option></select>
      </div>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {data && (<>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
          <Kpi label="NPS" value={n.nps === null ? 'None yet' : n.nps} hint={n.n === 0 ? 'Asked after the 5th published post' : n.enough ? `From ${n.n} answers` : `Early signal: only ${n.n} answer${n.n === 1 ? '' : 's'}. Needs ${n.minResponses} to mean much.`} />
          <Kpi label="Promoters, passives, detractors" value={`${n.promoters} / ${n.passives} / ${n.detractors}`} hint="9 to 10, 7 to 8, 0 to 6" />
          <Kpi label="Question answered" value={data.prompts.shown ? `${Math.round((data.prompts.answered / data.prompts.shown) * 100)}%` : 'None yet'} hint={`${data.prompts.answered} answered, ${data.prompts.dismissed} dismissed, ${data.prompts.open} open, of ${data.prompts.shown} shown`} />
          <Kpi label="Drafts rated useful" value={data.thumbs.upRate === null ? 'None yet' : `${data.thumbs.upRate}%`} hint={`${data.thumbs.up} up, ${data.thumbs.down} down`} />
        </div>
        <div className="grid lg:grid-cols-2 gap-3 mb-4">
          <NpsTrend weeks={n.byWeek} />
          <ThumbsBars weeks={data.thumbs.byWeek} />
        </div>
        {data.thumbs.reasons.length > 0 && (
          <div className="card p-4 mb-4">
            <h3 className="font-bold mb-2">Why drafts get a thumbs down</h3>
            <ul className="space-y-1.5">
              {data.thumbs.reasons.map((r: any) => { const max = data.thumbs.reasons[0].count; return (
                <li key={r.tag} className="flex items-center gap-3 text-sm"><span className="w-28 flex-shrink-0">{r.label}</span>
                  <span className="flex-1 h-2 rounded-full bg-gray-100"><span className="block h-2 rounded-full" style={{ width: `${(r.count / max) * 100}%`, background: PURPLE }} /></span><span className="w-6 text-right font-semibold">{r.count}</span></li>); })}
            </ul>
          </div>
        )}
        <Themes run={data.themes} onDone={() => setRev(r => r + 1)} />
        <p className="text-xs text-brand-muted mb-3">{data.note}</p>
        <CommentList rev={rev} />
      </>)}
    </div>
  );
}

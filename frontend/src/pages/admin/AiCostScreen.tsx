import React, { useState } from 'react';
import { adminCall } from './adminApi';
import { useAdminList } from './useAdminList';
import { BarChart } from './charts';
import { Badge, ConfirmDialog, State, Table, Td, Th } from './ui';

const usd = (n: number) => `$${Number(n).toFixed(Number(n) < 1 ? 3 : 2)}`;
const FLAG = { loss: ['red', 'Costs more than they pay'], free_heavy: ['amber', 'Heavy free user'] } as const;

export default function AiCostScreen() {
  const [days, setDays] = useState(30); const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('ai-cost', { days, rev });
  const [edit, setEdit] = useState(false); const [val, setVal] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const saveBudget = async () => {
    setBusy(true); setErr('');
    try { await adminCall('ai-budget-set', { dailyUsd: val.trim() === '' ? null : Number(val) }); setEdit(false); setRev(r => r + 1); } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const [cf, setCf] = useState(''); const [cp, setCp] = useState(''); const [hs, setHs] = useState(false); const [capMsg, setCapMsg] = useState(''); const [capBusy, setCapBusy] = useState(false);
  React.useEffect(() => { if (data?.caps) { setCf(String(data.caps.freeUsd)); setCp(String(data.caps.paidUsd)); setHs(!!data.caps.hardStop); } }, [data?.caps?.freeUsd, data?.caps?.paidUsd, data?.caps?.hardStop]);
  const saveCaps = async () => {
    setCapBusy(true); setCapMsg('');
    try { await adminCall('ai-caps-set', { freeUsd: Number(cf), paidUsd: Number(cp), hardStop: hs }); setCapMsg('Saved and logged.'); setRev(r => r + 1); } catch (e: any) { setCapMsg(e.message); }
    setCapBusy(false);
  };
  const t = data?.totals;
  return (
    <div>
      <div className="flex items-center gap-2 mb-3">
        {[1, 7, 30, 90].map(d => <button key={d} onClick={() => setDays(d)} aria-pressed={days === d} className={`px-3 py-1.5 rounded-lg text-sm border ${days === d ? 'bg-purple-50 font-bold' : ''}`}>{d === 1 ? 'Today' : `${d} days`}</button>)}
      </div>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {data && (<>
        {t.calls === 0 && <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-3 mb-3">No AI calls recorded in this period yet. The ledger starts counting the day it went live, and earlier spend cannot be recovered.</p>}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
          <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase">Spend</p><p className="text-2xl font-extrabold">{usd(t.cost)}</p><p className="text-xs text-brand-muted">{t.calls} calls, {t.searches} web searches</p></div>
          <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase">Average per call</p><p className="text-2xl font-extrabold">{t.calls ? usd(t.cost / t.calls) : '$0'}</p><p className="text-xs text-brand-muted">{t.avgLatencyMs} ms average time</p></div>
          <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase">Haiku share of calls</p><p className="text-2xl font-extrabold">{data.haikuShare === null ? 'None yet' : `${data.haikuShare}%`}</p></div>
          <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase">Daily budget</p>
            <p className="text-2xl font-extrabold">{data.budget.dailyUsd ? usd(data.budget.dailyUsd) : 'Not set'}</p>
            <p className="text-xs text-brand-muted">{usd(data.budget.spentTodayUsd)} spent today (UTC day)</p>
            <button className="underline text-xs mt-1" onClick={() => { setVal(data.budget.dailyUsd ? String(data.budget.dailyUsd) : ''); setErr(''); setEdit(true); }}>Change budget</button></div>
        </div>
        {data.caps && (
          <div className="card p-4 mb-4">
            <h3 className="font-bold mb-1">Daily AI caps per person</h3>
            <p className="text-xs text-brand-muted mb-3">When someone's AI spend reaches their cap, new AI requests stop until midnight UTC and they see a short message. The check can lag by about a minute. If the check itself fails, requests go through.</p>
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-sm">Free plan, US dollars<input className="input block !w-28 !py-1.5 mt-1" inputMode="decimal" value={cf} onChange={e => { setCf(e.target.value); setCapMsg(''); }} /></label>
              <label className="text-sm">Individual plan, US dollars<input className="input block !w-28 !py-1.5 mt-1" inputMode="decimal" value={cp} onChange={e => { setCp(e.target.value); setCapMsg(''); }} /></label>
              <label className="text-sm flex items-center gap-2 pb-2"><input type="checkbox" checked={hs} onChange={e => { setHs(e.target.checked); setCapMsg(''); }} />Pause AI for everyone when the daily budget is reached</label>
              <button className="btn-primary !py-1.5 !px-4 text-sm" disabled={capBusy} onClick={saveCaps}>{capBusy ? 'Saving...' : 'Save caps'}</button>
              {capMsg && <span className={`text-sm ${capMsg.startsWith('Saved') ? 'text-green-700' : 'text-red-600'}`} role="status">{capMsg}</span>}
            </div>
            {hs && !data.budget.dailyUsd && <p className="text-xs text-amber-800 mt-2">The pause only works once a daily budget is set above.</p>}
          </div>)}
        {t.unpricedCalls > 0 &&<p className="text-xs text-amber-800 mb-3">{t.unpricedCalls} calls used a model with no configured price, so their cost is an estimate. Set the price in AI_PRICES_JSON for exact numbers.</p>}
        {data.daily.length > 0 && <div className="mb-4"><BarChart label="Spend per day (USD)" color="#7c5cfc" data={data.daily.map((d: any) => ({ day: d.day, value: Number(Number(d.cost).toFixed(3)) }))} /></div>}

        <div className="grid lg:grid-cols-2 gap-4 mb-4">
          <div><h3 className="font-bold mb-2">By feature</h3>{data.byFeature.length === 0 ? <p className="text-sm text-brand-muted">Nothing yet.</p> :
            <Table><thead><tr><Th>Feature</Th><Th>Calls</Th><Th>Cost</Th><Th>Avg time</Th></tr></thead><tbody>{data.byFeature.map((f: any) => <tr key={f.feature}><Td>{f.feature}</Td><Td>{f.calls}</Td><Td>{usd(f.cost)}</Td><Td>{f.avgLatencyMs} ms</Td></tr>)}</tbody></Table>}</div>
          <div><h3 className="font-bold mb-2">By model</h3>{data.byModel.length === 0 ? <p className="text-sm text-brand-muted">Nothing yet.</p> :
            <Table><thead><tr><Th>Model</Th><Th>Calls</Th><Th>Cost</Th><Th>Avg</Th><Th>Slowest 5%</Th></tr></thead><tbody>{data.byModel.map((m: any) => <tr key={m.model}><Td>{m.model}{!m.priced && <span className="text-xs text-amber-700"> estimated</span>}</Td><Td>{m.calls}</Td><Td>{usd(m.cost)}</Td><Td>{m.avgLatencyMs} ms</Td><Td>{m.p95LatencyMs} ms</Td></tr>)}</tbody></Table>}</div>
        </div>

        <h3 className="font-bold mb-2">Cost per person against what they pay</h3>
        {data.topUsers.length === 0 ? <p className="text-sm text-brand-muted">Nothing yet.</p> :
          <Table><thead><tr><Th>Person</Th><Th>Plan</Th><Th>AI cost</Th><Th>Pays (period)</Th><Th>Margin</Th><Th /></tr></thead>
            <tbody>{data.topUsers.map((u: any) => (<tr key={u.userId}><Td>{u.email}</Td><Td>{u.tier}</Td><Td>{usd(u.cost)}</Td><Td>{usd(u.revenue)}</Td><Td className={u.margin < 0 ? 'text-red-700 font-semibold' : ''}>{usd(u.margin)}</Td>
              <Td>{u.flag && <Badge tone={FLAG[u.flag as keyof typeof FLAG][0] as any}>{FLAG[u.flag as keyof typeof FLAG][1]}</Badge>}</Td></tr>))}</tbody></Table>}
        <p className="text-xs text-brand-muted mt-3">{data.note} Automatic limits per plan and throttling of heavy use come in a later step, because they change what customers can do and need wording first.</p>
      </>)}
      {edit && (
        <ConfirmDialog title="Daily AI budget" confirmLabel="Save" busy={busy} onConfirm={saveBudget} onCancel={() => { if (!busy) setEdit(false); }}>
          <p>You get an email when spend reaches 80 percent and again at 100 percent of this amount, once per day. This does not stop any AI calls. Leave blank to turn alerts off.</p>
          <label className="block">USD per day <input className="input w-32 ml-2" inputMode="decimal" value={val} onChange={e => setVal(e.target.value)} /></label>
          {err && <p className="text-red-600" role="alert">{err}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}

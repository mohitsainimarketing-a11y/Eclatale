import React, { useState } from 'react';
import { useAdminList } from './useAdminList';
import { Badge, State, Table, Td, Th } from './ui';

const money = (n: number | null | undefined, cur = 'USD') => n === null || n === undefined ? 'Not enough data' : new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(n);
const pct = (n: number | null) => n === null ? 'Not enough data' : `${n}%`;

function Card({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return <div className="card p-4"><p className="text-xs font-semibold text-brand-muted uppercase tracking-wide">{label}</p><p className="text-2xl font-extrabold mt-1">{value}</p>{hint && <p className="text-xs text-brand-muted mt-1">{hint}</p>}</div>;
}

export default function RevenueScreen() {
  const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('revenue', { refresh: rev > 0, rev });
  const d = data; const cur = d?.currency || 'USD';
  return (
    <div>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {d && (<>
        <div className="flex items-center gap-3 mb-3">
          <Badge tone={d.mode === 'live' ? 'green' : 'amber'}>{d.mode === 'live' ? 'Live Stripe data' : d.mode === 'test' ? 'Stripe TEST mode: not real money' : 'Stripe mode unknown'}</Badge>
          <span className="text-xs text-brand-muted">As of {new Date(d.asOf).toLocaleTimeString()}</span>
          <button className="underline text-xs" onClick={() => setRev(r => r + 1)}>Refresh</button>
        </div>
        {d.truncated && <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-3 mb-3">Only the first 2000 subscriptions were counted, so totals are understated.</p>}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
          <Card label="MRR" value={money(d.mrr, cur)} hint={`ARR ${money(d.arr, cur)}. Active and past due, after discounts.`} />
          <Card label="Paying customers" value={d.counts.active + d.counts.pastDue} hint={`ARPU ${money(d.arpu, cur)}`} />
          <Card label="On free trial" value={d.counts.trialing} hint={`Would add ${money(d.trialPipelineMrr, cur)} a month if all convert`} />
          <Card label="New paying, 30 days" value={d.newPaid30} />
          <Card label="Churn, 30 days" value={pct(d.churn30.ratePct)} hint={`${d.churn30.paidCanceled} paying cancelled. ${d.churn30.trialCanceled} left during trial, not counted.`} />
          <Card label="Trial to paid" value={pct(d.trialConversion.ratePct)} hint={`${d.trialConversion.converted} of ${d.trialConversion.ended} finished trials`} />
          <Card label="Estimated lifetime value" value={money(d.churn30.estLtv, cur)} hint={d.churn30.estLifetimeMonths ? `About ${d.churn30.estLifetimeMonths} months at current churn. A rough guess.` : 'Needs at least one paid cancellation'} />
          <Card label="Refunds and disputes, 30 days" value={`${money(d.refunds30.amount, cur)} refunded`} hint={`${d.refunds30.count} refunds. ${d.disputes30.count} disputes (${d.disputes30.open} open) worth ${money(d.disputes30.amount, cur)}`} />
        </div>

        <div className="grid lg:grid-cols-2 gap-4 mb-4">
          <div><h3 className="font-bold mb-2">Money at risk</h3>
            <Table><tbody>
              <tr><Td>Payment failing (past due)</Td><Td>{d.counts.pastDue} customers</Td><Td>{money(d.mrrAtRisk.pastDue, cur)} a month</Td></tr>
              <tr><Td>Set to cancel at period end</Td><Td>{d.counts.scheduledToCancel} customers</Td><Td>{money(d.mrrAtRisk.scheduledToCancel, cur)} a month</Td></tr>
            </tbody></Table></div>
          <div><h3 className="font-bold mb-2">Monthly and annual plans</h3>
            <Table><thead><tr><Th>Plan</Th><Th>Customers</Th><Th>MRR</Th></tr></thead><tbody>
              <tr><Td>Monthly</Td><Td>{d.byInterval.monthly.subs}</Td><Td>{money(d.byInterval.monthly.mrr, cur)}</Td></tr>
              <tr><Td>Annual</Td><Td>{d.byInterval.annual.subs}</Td><Td>{money(d.byInterval.annual.mrr, cur)}</Td></tr>
              {d.byInterval.other.subs > 0 && <tr><Td>Other</Td><Td>{d.byInterval.other.subs}</Td><Td>{money(d.byInterval.other.mrr, cur)}</Td></tr>}
            </tbody></Table></div>
        </div>

        {d.chase.length > 0 && (<div className="mb-4"><h3 className="font-bold mb-2">Failed payments to chase</h3>
          <Table><thead><tr><Th>Person</Th><Th>Monthly value</Th></tr></thead><tbody>{d.chase.map((c: any, i: number) => <tr key={i}><Td>{c.email || 'Unknown'}</Td><Td>{money(c.monthly, cur)}</Td></tr>)}</tbody></Table></div>)}

        <div className="mb-4"><h3 className="font-bold mb-2">Marked as paid but not billed by Stripe: {d.unbilled.count}</h3>
          <p className="text-sm text-brand-muted mb-2">These people have a paid plan in Eclatale with no active, trialing or past due Stripe subscription. They are probably manual grants. They are not in MRR.</p>
          {d.unbilled.rows.length > 0 && <Table><thead><tr><Th>Person</Th><Th>Plan</Th><Th>Has Stripe customer</Th></tr></thead><tbody>{d.unbilled.rows.map((u: any) => <tr key={u.userId}><Td>{u.email}</Td><Td>{u.tier}</Td><Td>{u.hasStripeCustomer ? 'Yes' : 'No'}</Td></tr>)}</tbody></Table>}</div>
        <p className="text-xs text-brand-muted">{d.note}</p>
      </>)}
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { adminCall, fmtDate } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, ConfirmDialog, State, Table, Td, Th } from './ui';

type V = number | boolean | null;

const show = (v: V | undefined) => v === null || v === undefined ? 'Unlimited' : v === true ? 'On' : v === false ? 'Off' : String(v);
const rank = (v: V) => (v === null ? Infinity : typeof v === 'number' ? v : v ? 1 : 0);

/** A number box that can be cleared and retyped. Only a whole number from 0 to 100000 is passed up, anything else keeps the last good value. */
function CountInput({ value, onCommit, label }: { value: number; onCommit: (n: number) => void; label: string }) {
  const [text, setText] = useState(String(value));
  const parsed = text.trim() === '' ? NaN : Number(text);
  const valid = Number.isInteger(parsed) && parsed >= 0 && parsed <= 100000;
  useEffect(() => { setText(prev => (Number(prev) === value && prev.trim() !== '' ? prev : String(value))); }, [value]);
  return (
    <input className={`input !py-1 w-24 ${valid ? '' : 'border-red-400'}`} type="number" min={0} max={100000} step={1} inputMode="numeric" value={text} aria-label={label} aria-invalid={!valid}
      onChange={e => { setText(e.target.value); const n = e.target.value.trim() === '' ? NaN : Number(e.target.value); if (Number.isInteger(n) && n >= 0 && n <= 100000) onCommit(n); }}
      onBlur={() => setText(String(value))} />
  );
}

export default function PlansScreen() {
  const { data, loading, error, reload } = useAdminList<any>('plans-view', {});
  const [edits, setEdits] = useState<Record<string, Record<string, V>>>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const [risky, setRisky] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const plans: any[] = data?.plans || [];
  const keys: { key: string; label: string; help: string | null; kind: 'count' | 'toggle'; enforced: boolean }[] = data?.keys || [];
  const LABEL: Record<string, string> = Object.fromEntries(keys.map(k => [k.key, k.label]));
  const ordered = [...keys.filter(k => k.kind === 'count'), ...keys.filter(k => k.kind === 'toggle')];

  const value = (p: any, key: string): V => (edits[p.tier] && key in edits[p.tier] ? edits[p.tier][key] : p.gates[key]);
  const setValue = (p: any, key: string, v: V) => setEdits(prev => {
    const mine = { ...(prev[p.tier] || {}) };
    if (v === p.gates[key]) delete mine[key]; else mine[key] = v;
    return { ...prev, [p.tier]: mine };
  });
  const changed = (p: any) => Object.keys(edits[p.tier] || {});
  const loosening = (p: any) => changed(p).some(k => rank(edits[p.tier][k]) > rank(p.gates[k]));

  const close = () => { setConfirm(null); setRisky(''); setErr(''); };
  const save = async (tier: string, confirmRisky: boolean) => {
    setBusy(true); setErr('');
    try {
      await adminCall('plan-limits-save', { plan: tier, values: edits[tier], confirmRisky });
      setEdits(prev => ({ ...prev, [tier]: {} })); close(); reload();
    } catch (e: any) {
      if (e.code === 'confirm_risky') setRisky(e.message); else setErr(e.message);
    }
    setBusy(false);
  };

  const confirmPlan = plans.find(p => p.tier === confirm);

  return (
    <div>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {data && data.source === 'defaults' && (
        <p className="text-sm bg-amber-50 border border-amber-200 rounded-lg p-3 mb-3" role="alert">
          The limits table could not be read, so the app is running on its built in limits. Saving will not work until the plan limits migration is applied.
        </p>
      )}
      {plans.length > 0 && (<>
        <p className="text-sm text-brand-muted mb-3">Settings marked <Badge tone="gray">Not enforced yet</Badge> are shown in the app, but the server does not check them, so changing one has no effect on its own. The others are enforced on the server.</p>
        <Table>
          <thead><tr><Th><span className="inline-block min-w-[14rem]">Setting</span></Th>{plans.map(p => (
            <Th key={p.tier}><span className="capitalize">{p.tier}</span> <span className="font-normal">({p.users} {p.users === 1 ? 'person' : 'people'}, ${p.priceUsdMonthly} a month from Stripe)</span></Th>
          ))}</tr></thead>
          <tbody>
            {ordered.map((k, i) => (
              <React.Fragment key={k.key}>
              {(i === 0 || ordered[i - 1].kind !== k.kind) && (
                <tr><td colSpan={plans.length + 1} className="px-3 py-1.5 bg-gray-50 text-xs font-bold uppercase tracking-wide text-brand-muted">{k.kind === 'count' ? 'Limits' : 'Features'}</td></tr>
              )}
              <tr>
                <Td className="min-w-[14rem]">
                  <span className="font-medium">{k.label}</span>
                  {!k.enforced && <span className="ml-2 align-middle" title="The app shows this setting but the server does not check it yet"><Badge tone="gray">Not enforced yet</Badge></span>}
                  {k.help && <span className="block text-xs text-brand-muted">{k.help}</span>}
                </Td>
                {plans.map(p => {
                  const v = value(p, k.key); const dirty = edits[p.tier] && k.key in edits[p.tier];
                  return (
                    <Td key={p.tier} className={dirty ? 'bg-purple-50' : ''}>
                      {k.kind === 'toggle' ? (
                        <label className="inline-flex items-center gap-2"><input type="checkbox" checked={v === true} onChange={e => setValue(p, k.key, e.target.checked)} aria-label={`${LABEL[k.key]} for ${p.tier}`} /> {v ? 'On' : 'Off'}</label>
                      ) : (
                        <span className="inline-flex items-center gap-3 flex-wrap">
                          {v === null
                            ? <input className="input !py-1 w-24" type="number" disabled value="" readOnly aria-label={`${LABEL[k.key]} for ${p.tier}`} />
                            : <CountInput value={v as number} label={`${LABEL[k.key]} for ${p.tier}`} onCommit={n => setValue(p, k.key, n)} />}
                          <label className="inline-flex items-center gap-1 text-sm"><input type="checkbox" checked={v === null} onChange={e => setValue(p, k.key, e.target.checked ? null : (typeof p.defaults[k.key] === 'number' ? p.defaults[k.key] : 10))} aria-label={`${LABEL[k.key]} unlimited for ${p.tier}`} /> Unlimited</label>
                        </span>
                      )}
                    </Td>
                  );
                })}
              </tr>
              </React.Fragment>
            ))}
            <tr>
              <Td><span className="text-xs text-brand-muted">Last saved</span></Td>
              {plans.map(p => (
                <Td key={p.tier}>
                  <p className="text-xs text-brand-muted mb-2">{p.updatedAt ? fmtDate(p.updatedAt) : 'Never saved, using the built in limits'}</p>
                  <button className="btn-primary !py-2 !px-4 mr-2" disabled={changed(p).length === 0} onClick={() => setConfirm(p.tier)}>Review {changed(p).length || ''} change{changed(p).length === 1 ? '' : 's'}</button>
                  {changed(p).length > 0 && <button className="underline text-sm" onClick={() => setEdits(prev => ({ ...prev, [p.tier]: {} }))}>Discard</button>}
                </Td>
              ))}
            </tr>
          </tbody>
        </Table>
        <p className="text-xs text-brand-muted mt-3">{data.note}</p>
      </>)}

      {confirmPlan && (
        <ConfirmDialog title={`Save changes to the ${confirmPlan.tier} plan`} confirmLabel={risky ? 'Save anyway' : 'Save'} danger={!!risky} busy={busy}
          onCancel={close} onConfirm={() => save(confirmPlan.tier, !!risky)}>
          <ul className="list-disc pl-5 space-y-1">
            {changed(confirmPlan).map(k => <li key={k}>{LABEL[k] || k}: {show(confirmPlan.gates[k])} to <strong>{show(edits[confirmPlan.tier][k])}</strong></li>)}
          </ul>
          {confirmPlan.tier === 'free' && loosening(confirmPlan) && <p className="text-amber-800 bg-amber-50 rounded p-2">This gives people on the free plan more than they get today. Check it is what you want before saving.</p>}
          <p className="text-brand-muted">{confirmPlan.users} {confirmPlan.users === 1 ? 'person is' : 'people are'} on this plan. The change is recorded in the audit log and reaches every server within 5 minutes.</p>
          {risky && <p className="text-red-700 bg-red-50 rounded p-2" role="alert">{risky} Press Save anyway only if you mean it.</p>}
          {err && <p className="text-red-600" role="alert">{err}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}

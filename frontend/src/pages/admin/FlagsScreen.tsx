import React, { useState } from 'react';
import { adminCall } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, ConfirmDialog, State, Table, Td, Th } from './ui';

const BLANK = { key: '', description: '', enabled: false, rollout_percent: 100, plans: [] as string[], allow: '' };

export default function FlagsScreen() {
  const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('flags-list', { rev });
  const [form, setForm] = useState<any>(null); const [isNew, setIsNew] = useState(false);
  const [del, setDel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const flags: any[] = data?.flags || [];

  const open = (f?: any) => { setErr(''); setIsNew(!f); setForm(f ? { key: f.key, description: f.description, enabled: f.enabled, rollout_percent: f.rollout_percent, plans: f.plans, allow: (f.allow_user_ids || []).join('\n') } : { ...BLANK }); };
  const save = async (override?: any) => {
    const f = override || form; setBusy(true); setErr('');
    try {
      await adminCall('flag-save', { key: f.key, description: f.description, enabled: f.enabled, rollout_percent: Number(f.rollout_percent), plans: f.plans, allow_user_ids: String(f.allow || '').split(/[\s,]+/).filter(Boolean) });
      setForm(null); setRev(r => r + 1);
    } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const toggle = (f: any) => save({ key: f.key, description: f.description, enabled: !f.enabled, rollout_percent: f.rollout_percent, plans: f.plans, allow: (f.allow_user_ids || []).join('\n') });
  const remove = async () => { setBusy(true); setErr(''); try { await adminCall('flag-delete', { key: del }); setDel(null); setRev(r => r + 1); } catch (e: any) { setErr(e.message); } setBusy(false); };
  const who = (f: any) => [f.plans.length ? `${f.plans.join(', ')} plans` : 'All plans', `${f.rollout_percent}%`, f.allow_user_ids.length ? `${f.allow_user_ids.length} always on` : ''].filter(Boolean).join('. ');

  return (
    <div>
      <div className="flex items-center mb-3"><p className="text-sm text-brand-muted flex-1">A flag decides who sees a feature without a release. Turning a flag off switches it off for everyone straight away, including people on its allow list. The product asks for flags by key, and a missing flag counts as off.</p>
        <button className="btn-primary" onClick={() => open()}>New flag</button></div>
      <State loading={loading && !data} error={error} empty={!loading && !error && flags.length === 0} onRetry={reload} />
      {flags.length > 0 && (
        <Table><thead><tr><Th>Key</Th><Th>State</Th><Th>Who gets it</Th><Th>Description</Th><Th /></tr></thead>
          <tbody>{flags.map(f => (
            <tr key={f.key}><Td><code>{f.key}</code></Td><Td><Badge tone={f.enabled ? 'green' : 'gray'}>{f.enabled ? 'On' : 'Off'}</Badge></Td><Td>{who(f)}</Td><Td>{f.description}</Td>
              <Td><button className="underline text-sm mr-3" onClick={() => toggle(f)} disabled={busy}>{f.enabled ? 'Turn off' : 'Turn on'}</button>
                <button className="underline text-sm mr-3" onClick={() => open(f)}>Edit</button>
                <button className="underline text-sm text-red-700" onClick={() => { setErr(''); setDel(f.key); }}>Delete</button></Td></tr>))}</tbody></Table>)}
      {err && !form && !del && <p className="text-red-600 text-sm mt-2" role="alert">{err}</p>}

      {form && (
        <ConfirmDialog title={isNew ? 'New flag' : `Edit ${form.key}`} confirmLabel="Save" busy={busy} disabled={!form.key} onConfirm={() => save()} onCancel={() => { if (!busy) setForm(null); }}>
          <label className="block text-sm">Key <input className="input w-full" value={form.key} disabled={!isNew} placeholder="new_editor" onChange={e => setForm({ ...form, key: e.target.value.toLowerCase() })} /></label>
          <label className="block text-sm">What it controls <input className="input w-full" value={form.description} maxLength={300} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} /> Enabled</label>
          <label className="block text-sm">Share of people, 0 to 100 percent <input className="input w-24 ml-2" inputMode="numeric" value={form.rollout_percent} onChange={e => setForm({ ...form, rollout_percent: e.target.value })} /></label>
          <fieldset className="text-sm"><legend>Only these plans (none ticked means all)</legend>
            {['free', 'individual'].map(p => <label key={p} className="mr-4"><input type="checkbox" checked={form.plans.includes(p)} onChange={e => setForm({ ...form, plans: e.target.checked ? [...form.plans, p] : form.plans.filter((x: string) => x !== p) })} /> {p}</label>)}</fieldset>
          <label className="block text-sm">Always on for these user ids (one per line) <textarea className="input w-full h-20" value={form.allow} onChange={e => setForm({ ...form, allow: e.target.value })} /></label>
          {err && <p className="text-red-600 text-sm" role="alert">{err}</p>}
        </ConfirmDialog>)}

      {del && (
        <ConfirmDialog title={`Delete ${del}?`} confirmLabel="Delete flag" danger busy={busy} onConfirm={remove} onCancel={() => { if (!busy) setDel(null); }}>
          <p>Anything in the product that asks for this flag will treat it as off. This cannot be undone, but you can create it again.</p>
          {err && <p className="text-red-600" role="alert">{err}</p>}
        </ConfirmDialog>)}
    </div>
  );
}

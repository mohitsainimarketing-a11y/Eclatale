import React, { useState } from 'react';
import { adminCall } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, ConfirmDialog, State, Table, Td, Th } from './ui';

const BLANK = { id: '', title: '', body: '', kind: 'info', plans: [] as string[], starts_at: '', ends_at: '', active: true, dismissible: true, link_url: '', link_label: '' };
const TONE: Record<string, 'green' | 'amber' | 'red' | 'gray'> = { live: 'green', scheduled: 'amber', ended: 'gray', paused: 'gray' };
const local = (iso: string | null) => iso ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
const STYLE: Record<string, string> = { info: 'bg-purple-50 border-purple-200 text-purple-900', warning: 'bg-amber-50 border-amber-200 text-amber-900', maintenance: 'bg-red-50 border-red-200 text-red-900' };

export default function AnnouncementsScreen() {
  const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('announcements-list', { rev });
  const [form, setForm] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const list: any[] = data?.announcements || [];

  const open = (a?: any) => { setErr(''); setForm(a ? { ...a, starts_at: local(a.starts_at), ends_at: local(a.ends_at), link_url: a.link_url || '', link_label: a.link_label || '' } : { ...BLANK }); };
  const payload = (f: any) => ({ ...f, id: f.id || undefined, starts_at: f.starts_at ? new Date(f.starts_at).toISOString() : undefined, ends_at: f.ends_at ? new Date(f.ends_at).toISOString() : null });
  const save = async (f = form) => { setBusy(true); setErr(''); try { await adminCall('announcement-save', payload(f)); setForm(null); setRev(r => r + 1); } catch (e: any) { setErr(e.message); } setBusy(false); };
  const pause = (a: any) => save({ ...a, starts_at: local(a.starts_at), ends_at: local(a.ends_at), active: !a.active });
  const remove = async () => { setBusy(true); setErr(''); try { await adminCall('announcement-delete', { id: del.id }); setDel(null); setRev(r => r + 1); } catch (e: any) { setErr(e.message); } setBusy(false); };

  return (
    <div>
      <div className="flex items-center mb-3"><p className="text-sm text-brand-muted flex-1">A banner shown at the top of the app to signed in people. It is plain text, up to 3 show at once, and people can dismiss it unless it is a maintenance notice. Changes reach people within about 5 minutes.</p>
        <button className="btn-primary" onClick={() => open()}>New announcement</button></div>
      <State loading={loading && !data} error={error} empty={!loading && !error && list.length === 0} onRetry={reload} />
      {list.length > 0 && (
        <Table><thead><tr><Th>Title</Th><Th>Status</Th><Th>Type</Th><Th>Who</Th><Th>Runs</Th><Th /></tr></thead>
          <tbody>{list.map(a => (
            <tr key={a.id}><Td>{a.title}</Td><Td><Badge tone={TONE[a.status]}>{a.status}</Badge></Td><Td>{a.kind}</Td><Td>{a.plans.length ? a.plans.join(', ') : 'Everyone'}</Td>
              <Td>{new Date(a.starts_at).toLocaleString()}{a.ends_at ? ` to ${new Date(a.ends_at).toLocaleString()}` : ' onward'}</Td>
              <Td><button className="underline text-sm mr-3" onClick={() => pause(a)} disabled={busy}>{a.active ? 'Pause' : 'Resume'}</button>
                <button className="underline text-sm mr-3" onClick={() => open(a)}>Edit</button>
                <button className="underline text-sm text-red-700" onClick={() => { setErr(''); setDel(a); }}>Delete</button></Td></tr>))}</tbody></Table>)}
      {err && !form && !del && <p className="text-red-600 text-sm mt-2" role="alert">{err}</p>}

      {form && (
        <ConfirmDialog title={form.id ? 'Edit announcement' : 'New announcement'} confirmLabel="Save" busy={busy} disabled={!form.title || !form.body} onConfirm={() => save()} onCancel={() => { if (!busy) setForm(null); }}>
          <label className="block text-sm">Title <input className="input w-full" maxLength={80} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} /></label>
          <label className="block text-sm">Message <textarea className="input w-full h-20" maxLength={400} value={form.body} onChange={e => setForm({ ...form, body: e.target.value })} /></label>
          <label className="block text-sm">Type <select className="input ml-2" value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value, dismissible: e.target.value !== 'maintenance' })}><option value="info">Info</option><option value="warning">Warning</option><option value="maintenance">Maintenance</option></select></label>
          <fieldset className="text-sm"><legend>Only these plans (none ticked means everyone)</legend>
            {['free', 'individual'].map(p => <label key={p} className="mr-4"><input type="checkbox" checked={form.plans.includes(p)} onChange={e => setForm({ ...form, plans: e.target.checked ? [...form.plans, p] : form.plans.filter((x: string) => x !== p) })} /> {p}</label>)}</fieldset>
          <div className="flex gap-3 text-sm"><label>Starts <input type="datetime-local" className="input" value={form.starts_at} onChange={e => setForm({ ...form, starts_at: e.target.value })} /></label>
            <label>Ends (optional) <input type="datetime-local" className="input" value={form.ends_at} onChange={e => setForm({ ...form, ends_at: e.target.value })} /></label></div>
          <p className="text-xs text-brand-muted">Leave Starts blank to start now. Times are in your time zone.</p>
          <div className="flex gap-3 text-sm"><label className="flex-1">Link (https, optional) <input className="input w-full" value={form.link_url} onChange={e => setForm({ ...form, link_url: e.target.value })} /></label>
            <label>Link text <input className="input w-32" maxLength={40} value={form.link_label} onChange={e => setForm({ ...form, link_label: e.target.value })} /></label></div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.dismissible} onChange={e => setForm({ ...form, dismissible: e.target.checked })} /> People can dismiss it</label>
          <div className={`border rounded-xl px-4 py-3 text-sm ${STYLE[form.kind]}`}><p className="font-bold">{form.title || 'Title'}</p><p>{form.body || 'Your message appears here.'}</p></div>
          {err && <p className="text-red-600 text-sm" role="alert">{err}</p>}
        </ConfirmDialog>)}

      {del && (
        <ConfirmDialog title={`Delete "${del.title}"?`} confirmLabel="Delete" danger busy={busy} onConfirm={remove} onCancel={() => { if (!busy) setDel(null); }}>
          <p>It disappears for everyone within about 5 minutes. This cannot be undone. Pause it instead if you may need it again.</p>
          {err && <p className="text-red-600" role="alert">{err}</p>}
        </ConfirmDialog>)}
    </div>
  );
}

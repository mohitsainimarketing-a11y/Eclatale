import React, { useState } from 'react';
import { adminCall, fmtDate } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, State, Table, Td, Th } from './ui';

export default function RequestsScreen() {
  const [filter, setFilter] = useState('open'); const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('requests-list', { status: filter, rev });
  const [f, setF] = useState({ email: '', kind: 'export', receivedAt: '', note: '' });
  const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<any>) => { setBusy(true); setMsg(''); try { await fn(); setRev(r => r + 1); } catch (e: any) { setMsg(e.message); } setBusy(false); };

  const exportJson = (r: any) => run(async () => {
    if (!r.user_id) throw new Error('No account uses this email, so there is nothing to export.');
    const d = await adminCall('data-export', { userId: r.user_id });
    const url = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `eclatale-data-${r.id.slice(0, 8)}.json`; a.click(); URL.revokeObjectURL(url);
  });
  const tone = (d: number, s: string) => (s === 'done' || s === 'rejected' ? 'gray' : d < 0 ? 'red' : d <= 7 ? 'amber' : 'green') as any;

  return (
    <div>
      <p className="text-sm text-brand-muted mb-3">Privacy requests must be completed within 30 days of the day the person asked. Deleting an account is done from the user page, where it asks you to confirm.</p>
      <form className="card p-4 mb-4 grid sm:grid-cols-5 gap-2 items-end" onSubmit={e => { e.preventDefault(); run(async () => { await adminCall('request-create', { ...f, receivedAt: f.receivedAt || undefined }); setF({ email: '', kind: 'export', receivedAt: '', note: '' }); }); }}>
        <label className="text-sm sm:col-span-2">Email<input className="input w-full" type="email" required value={f.email} onChange={e => setF({ ...f, email: e.target.value })} /></label>
        <label className="text-sm">Type<select className="input w-full" value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}><option value="export">Export my data</option><option value="delete">Delete my data</option></select></label>
        <label className="text-sm">Asked on<input className="input w-full" type="date" value={f.receivedAt} onChange={e => setF({ ...f, receivedAt: e.target.value })} /></label>
        <button className="btn-primary !py-2" disabled={busy}>Log request</button>
      </form>
      {msg && <p className="text-sm text-red-600 mb-2" role="alert">{msg}</p>}
      <select className="input mb-3" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Filter"><option value="open">Open</option><option value="done">Done</option><option value="rejected">Rejected</option><option value="">All</option></select>
      <State loading={loading && !data} error={error} empty={!!data && data.rows.length === 0} onRetry={reload} />
      {data && data.rows.length > 0 && (
        <Table><thead><tr><Th>Person</Th><Th>Type</Th><Th>Asked</Th><Th>Deadline</Th><Th>Status</Th><Th /></tr></thead>
          <tbody>{data.rows.map((r: any) => (<tr key={r.id}><Td>{r.email}{r.user_id ? '' : <span className="text-xs text-brand-muted"> (no account)</span>}</Td><Td>{r.kind === 'export' ? 'Export' : 'Delete'}</Td><Td>{fmtDate(r.requested_at)}</Td>
            <Td><Badge tone={tone(r.daysLeft, r.status)}>{r.status === 'done' || r.status === 'rejected' ? 'Closed' : r.daysLeft < 0 ? `${-r.daysLeft} days overdue` : `${r.daysLeft} days left`}</Badge></Td>
            <Td>{r.status}</Td>
            <Td className="whitespace-nowrap">
              {r.kind === 'export' && r.status !== 'done' && <button className="underline text-sm mr-3" disabled={busy} onClick={() => exportJson(r)}>Download data</button>}
              {r.status === 'open' && <button className="underline text-sm mr-3" disabled={busy} onClick={() => run(() => adminCall('request-status', { id: r.id, status: 'in_progress' }))}>Start</button>}
              {(r.status === 'open' || r.status === 'in_progress') && <>
                <button className="underline text-sm mr-3" disabled={busy} onClick={() => { if (window.confirm('Mark this request as completed? Make sure the person has been told.')) run(() => adminCall('request-status', { id: r.id, status: 'done' })); }}>Mark done</button>
                <button className="underline text-sm" disabled={busy} onClick={() => { if (window.confirm('Reject this request?')) run(() => adminCall('request-status', { id: r.id, status: 'rejected' })); }}>Reject</button></>}
            </Td></tr>))}</tbody></Table>
      )}
    </div>
  );
}

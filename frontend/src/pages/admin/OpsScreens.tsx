import React, { useState } from 'react';
import { adminCall, fmtDate } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, Pager, State, Table, Td, Th } from './ui';

const emailTone = (s: string) => (s === 'sent' ? 'green' : s === 'failed' ? 'red' : 'gray') as 'green' | 'red' | 'gray';

export function EmailsScreen() {
  const [f, setF] = useState({ type: '', status: '' });
  const [page, setPage] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('emails-list', { ...f, page });
  const set = (k: string, v: string) => { setPage(0); setF(p => ({ ...p, [k]: v })); };
  const types = data ? Object.keys(data.byType).sort() : [];
  return (
    <div>
      {data && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
          {types.map(t => {
            const s = data.byType[t]; const total = s.sent + s.failed + s.skipped;
            return <div key={t} className="card p-3"><p className="text-xs font-semibold text-brand-muted uppercase">{t.replace(/_/g, ' ')}</p>
              <p className="text-lg font-extrabold">{s.sent} <span className="text-xs font-normal text-brand-muted">sent of {total} (30 days)</span></p>
              {s.failed > 0 && <Badge tone="red">{s.failed} failed</Badge>}</div>;
          })}
        </div>
      )}
      {data && <p className="text-xs text-brand-muted mb-3">Monday Brief tracking, last 30 days: {data.tracked30d.opens} opens, {data.tracked30d.clicks} clicks. {data.tracked30d.note}</p>}
      <div className="flex gap-2 mb-3">
        <select className="input" value={f.type} onChange={e => set('type', e.target.value)} aria-label="Email type"><option value="">All types</option>{types.map(t => <option key={t} value={t}>{t}</option>)}</select>
        <select className="input" value={f.status} onChange={e => set('status', e.target.value)} aria-label="Status"><option value="">All statuses</option><option value="sent">Sent</option><option value="failed">Failed</option><option value="skipped">Skipped</option></select>
      </div>
      <State loading={loading && !data} error={error} empty={!!data && data.rows.length === 0} onRetry={reload} />
      {data && data.rows.length > 0 && (<>
        <Table><thead><tr><Th>When</Th><Th>Type</Th><Th>To</Th><Th>Status</Th><Th>Detail</Th></tr></thead>
          <tbody>{data.rows.map((r: any) => (<tr key={r.id}><Td>{fmtDate(r.sent_at)}</Td><Td>{r.email_type}</Td><Td>{r.sent_to}</Td>
            <Td><Badge tone={emailTone(r.status)}>{r.status}</Badge></Td><Td className="max-w-xs truncate">{r.metadata?.error || r.metadata?.reason || ''}</Td></tr>))}</tbody></Table>
        <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
      </>)}
    </div>
  );
}

export function QueueScreen() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(0);
  const [rev, setRev] = useState(0);
  const [msg, setMsg] = useState('');
  const { data, loading, error, reload } = useAdminList<any>('queue-list', { scheduleStatus: status, page, rev });
  const cancel = async (id: string) => {
    if (!window.confirm('Cancel this scheduled post? It will not be published. The user can reschedule it.')) return;
    setMsg('');
    try { await adminCall('queue-cancel', { postId: id }); setRev(r => r + 1); } catch (e: any) { setMsg(e.message); }
  };
  const tone = (s: string) => (s === 'failed' ? 'red' : s === 'cancelled' ? 'gray' : s === 'needs_approval' ? 'amber' : 'green') as any;
  return (
    <div>
      {data && (
        <div className="grid grid-cols-2 gap-3 mb-4">
          <div className="card p-3"><p className="text-xs font-semibold text-brand-muted uppercase">Failed publishes, 7 days</p><p className="text-2xl font-extrabold">{data.failedPublishes7d}</p></div>
          <div className="card p-3"><p className="text-xs font-semibold text-brand-muted uppercase">LinkedIn tokens expiring in 7 days</p><p className="text-2xl font-extrabold">{data.expiringTokens.length}</p></div>
        </div>
      )}
      <select className="input mb-3" value={status} onChange={e => { setPage(0); setStatus(e.target.value); }} aria-label="Schedule status">
        <option value="">All statuses</option><option value="scheduled">Scheduled</option><option value="needs_approval">Needs approval</option><option value="failed">Failed</option><option value="cancelled">Cancelled</option>
      </select>
      {msg && <p className="text-sm text-red-600 mb-2" role="alert">{msg}</p>}
      <State loading={loading && !data} error={error} empty={!!data && data.rows.length === 0} onRetry={reload} />
      {data && data.rows.length > 0 && (<>
        <Table><thead><tr><Th>Topic</Th><Th>Status</Th><Th>Scheduled for</Th><Th>Failure reason</Th><Th /></tr></thead>
          <tbody>{data.rows.map((r: any) => (<tr key={r.id}><Td className="max-w-xs truncate">{r.topic || 'Untitled'}</Td>
            <Td><Badge tone={tone(r.schedule_status)}>{String(r.schedule_status).replace(/_/g, ' ')}</Badge></Td><Td>{r.scheduled_for ? fmtDate(r.scheduled_for) : 'Not set'}</Td>
            <Td className="text-red-700 max-w-xs truncate">{r.failureReason || ''}</Td>
            <Td>{r.status !== 'published' && r.schedule_status !== 'cancelled' && <button className="underline text-sm" onClick={() => cancel(r.id)}>Cancel</button>}</Td></tr>))}</tbody></Table>
        <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
      </>)}
    </div>
  );
}

export function AuditScreen() {
  const [page, setPage] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('audit-list', { page });
  return (
    <div>
      <p className="text-sm text-brand-muted mb-3">Every admin action is recorded here. This list cannot be edited.</p>
      <State loading={loading && !data} error={error} empty={!!data && data.rows.length === 0} onRetry={reload} />
      {data && data.rows.length > 0 && (<>
        <Table><thead><tr><Th>When</Th><Th>Action</Th><Th>Target</Th><Th>Details</Th><Th>IP</Th></tr></thead>
          <tbody>{data.rows.map((r: any) => (<tr key={r.id}><Td>{fmtDate(r.created_at)}</Td><Td>{r.action}</Td><Td>{r.target_type ? `${r.target_type} ${String(r.target_id || '').slice(0, 8)}` : ''}</Td>
            <Td className="max-w-xs truncate">{JSON.stringify(r.details)}</Td><Td>{r.ip}</Td></tr>))}</tbody></Table>
        <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
      </>)}
    </div>
  );
}

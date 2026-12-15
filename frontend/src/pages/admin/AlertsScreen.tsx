import React, { useState } from 'react';
import { adminCall, fmtDate } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, State, Table, Td, Th } from './ui';

export default function AlertsScreen() {
  const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('alerts-list', { rev });
  const [busy, setBusy] = useState(''); const [msg, setMsg] = useState('');
  const act = async (id: string, op: string, params: Record<string, unknown>, done?: string) => {
    setBusy(id); setMsg('');
    try { const r = await adminCall<any>(op, params); setRev(x => x + 1); if (done) setMsg(typeof r?.opened === 'number' ? `Checked ${r.checked} rules. ${r.opened} opened, ${r.resolved} resolved, ${r.emailedAdmins} admin${r.emailedAdmins === 1 ? '' : 's'} emailed.` : done); }
    catch (e: any) { setMsg(e.message); }
    setBusy('');
  };
  const open: any[] = data?.open || [], recent: any[] = data?.recent || [], muted: string[] = data?.muted || [];
  return (
    <div>
      <div className="flex items-center gap-3 mb-3">
        <p className="text-sm text-brand-muted flex-1">Checked every hour. When something breaks you get one email, and a reminder after 24 hours if it is still open. An alert closes itself when the problem goes away.</p>
        <button className="btn-secondary" disabled={busy === 'check'} onClick={() => act('check', 'alerts-check-now', {}, 'Checked.')}>{busy === 'check' ? 'Checking...' : 'Check now'}</button>
      </div>
      {msg && <p className="text-sm mb-3" role="status">{msg}</p>}
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {data && (<>
        <h3 className="font-bold mb-2">Open alerts</h3>
        {open.length === 0 ? <p className="text-sm text-green-700 mb-4">Nothing needs attention right now.</p> :
          <Table><thead><tr><Th>What</Th><Th>Level</Th><Th>Since</Th><Th>Detail</Th><Th /></tr></thead>
            <tbody>{open.map(a => (
              <tr key={a.id}><Td>{a.title}</Td><Td><Badge tone={a.severity === 'critical' ? 'red' : 'amber'}>{a.severity}</Badge></Td><Td>{fmtDate(a.opened_at)}</Td><Td>{a.detail}</Td>
                <Td>{a.acknowledged_at ? <span className="text-xs text-brand-muted">Acknowledged</span> : <button className="underline text-sm mr-3" disabled={busy === a.id} onClick={() => act(a.id, 'alert-ack', { id: a.id })}>Acknowledge</button>}
                  <button className="underline text-sm" disabled={busy === a.id} onClick={() => act(a.id, 'alert-mute', { key: a.key, mute: true })}>Mute this rule</button></Td></tr>))}</tbody></Table>}

        {muted.length > 0 && (<div className="mt-4"><h3 className="font-bold mb-2">Muted rules</h3>
          <p className="text-sm text-brand-muted mb-2">These never open an alert or send an email until you turn them back on.</p>
          <ul>{muted.map(k => <li key={k} className="text-sm mb-1"><code>{k}</code> <button className="underline ml-2" disabled={busy === k} onClick={() => act(k, 'alert-mute', { key: k, mute: false })}>Unmute</button></li>)}</ul></div>)}

        <h3 className="font-bold mt-5 mb-2">Recently closed</h3>
        {recent.length === 0 ? <p className="text-sm text-brand-muted">None yet.</p> :
          <Table><thead><tr><Th>What</Th><Th>Opened</Th><Th>Closed</Th></tr></thead>
            <tbody>{recent.map(a => <tr key={a.id}><Td>{a.title}</Td><Td>{fmtDate(a.opened_at)}</Td><Td>{fmtDate(a.resolved_at)}</Td></tr>)}</tbody></Table>}
        <p className="text-xs text-brand-muted mt-4">Rules cover every system health check, every scheduled job, failing customer payments, and AI spend over double the weekly average. Emails go to every admin account.</p>
      </>)}
    </div>
  );
}

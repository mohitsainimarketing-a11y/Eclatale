import React, { useState } from 'react';
import { adminCall, fmtDate } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, ConfirmDialog, Pager, State, Table, Td, Th } from './ui';

function Composer({ onDone, addressSet }: { onDone: () => void; addressSet: boolean }) {
  const [id, setId] = useState(''); const [subject, setSubject] = useState(''); const [body, setBody] = useState('');
  const [preview, setPreview] = useState(''); const [when, setWhen] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [ok, setOk] = useState(''); const [confirm, setConfirm] = useState(false); const [recipients, setRecipients] = useState<number | null>(null);
  const run = async (fn: () => Promise<any>) => { setBusy(true); setErr(''); setOk(''); try { await fn(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  const save = async () => { const r = await adminCall('campaign-save', { id: id || undefined, subject, body }); setId(r.id); setSubject(r.subject); setBody(r.body); return r.id as string; };
  return (
    <div className="card p-4 mb-6">
      <h3 className="font-bold mb-3">New campaign</h3>
      {!addressSet && <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-3 mb-3">No mailing address is set yet. You can write and test, but sending is blocked until BRIEF_MAILING_ADDRESS is set. Canadian anti spam law requires it in every commercial email.</p>}
      <input className="input w-full mb-2" placeholder="Subject" maxLength={150} value={subject} onChange={e => setSubject(e.target.value)} aria-label="Subject" />
      <textarea className="input w-full mb-2" rows={9} placeholder="Write your message. Blank lines make new paragraphs. Links must start with https." maxLength={20000} value={body} onChange={e => setBody(e.target.value)} aria-label="Message" />
      <div className="flex flex-wrap gap-2 items-center">
        <button className="px-3 py-1.5 border rounded-lg text-sm" disabled={busy || !body} onClick={() => run(async () => setPreview((await adminCall('campaign-preview', { subject, body })).html))}>Preview</button>
        <button className="px-3 py-1.5 border rounded-lg text-sm" disabled={busy || !subject || !body} onClick={() => run(async () => { await save(); setOk('Draft saved.'); onDone(); })}>Save draft</button>
        <button className="px-3 py-1.5 border rounded-lg text-sm" disabled={busy || !subject || !body} onClick={() => run(async () => { const cid = await save(); await adminCall('campaign-test', { id: cid }); setOk('Test sent to your own email.'); })}>Send test to me</button>
        <label className="text-sm ml-auto">Send at <input type="datetime-local" className="input !py-1" value={when} onChange={e => setWhen(e.target.value)} /> <span className="text-xs text-brand-muted">(blank means now)</span></label>
        <button className="btn-primary !py-2 !px-4" disabled={busy || !subject || !body} onClick={() => run(async () => { await save(); const s = await adminCall('subscribers-list', { pageSize: 1 }); setRecipients(s.counts.sendable); setConfirm(true); })}>Send to subscribers</button>
      </div>
      {ok && <p className="text-sm text-green-700 mt-2" role="status">{ok}</p>}
      {err && !confirm && <p className="text-sm text-red-600 mt-2" role="alert">{err}</p>}
      {preview && <iframe title="Email preview" className="w-full h-96 border rounded-lg mt-3 bg-white" sandbox="" srcDoc={preview} />}
      {confirm && (
        <ConfirmDialog title="Send this newsletter" confirmLabel="Send" danger busy={busy} onCancel={() => setConfirm(false)}
          onConfirm={() => run(async () => { await adminCall('campaign-schedule', { id, scheduledFor: when ? new Date(when).toISOString() : undefined }); setConfirm(false); setOk('Scheduled. It goes out within about 10 minutes of the send time.'); setId(''); setSubject(''); setBody(''); setPreview(''); onDone(); })}>
          <p>This emails <strong>{recipients} subscriber{recipients === 1 ? '' : 's'}</strong> who agreed to receive it. It cannot be unsent.</p>
          <p>Subject: {subject}</p>
          {err && <p className="text-red-600" role="alert">{err}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}

export default function NewsletterScreen() {
  const [rev, setRev] = useState(0); const [filter, setFilter] = useState(''); const [page, setPage] = useState(0);
  const camps = useAdminList<any>('campaigns-list', { rev });
  const subs = useAdminList<any>('subscribers-list', { filter, page, rev });
  const [msg, setMsg] = useState('');
  const cancel = async (id: string) => { if (!window.confirm('Cancel this campaign? No more emails will be sent for it.')) return; try { await adminCall('campaign-cancel', { id }); setRev(r => r + 1); } catch (e: any) { setMsg(e.message); } };
  const tone = (s: string) => (s === 'sent' ? 'green' : s === 'cancelled' ? 'gray' : s === 'draft' ? 'gray' : 'amber') as any;
  return (
    <div>
      <Composer addressSet={camps.data ? camps.data.mailingAddressSet : true} onDone={() => setRev(r => r + 1)} />
      <h3 className="font-bold mb-2">Campaigns</h3>
      {msg && <p className="text-sm text-red-600 mb-2" role="alert">{msg}</p>}
      <State loading={camps.loading && !camps.data} error={camps.error} empty={!!camps.data && camps.data.rows.length === 0} onRetry={camps.reload} />
      {camps.data && camps.data.rows.length > 0 && (
        <Table><thead><tr><Th>Subject</Th><Th>Status</Th><Th>When</Th><Th>Sent</Th><Th>Failed</Th><Th /></tr></thead>
          <tbody>{camps.data.rows.map((c: any) => (<tr key={c.id}><Td className="max-w-xs truncate">{c.subject}</Td><Td><Badge tone={tone(c.status)}>{c.status}</Badge></Td>
            <Td>{fmtDate(c.finished_at || c.scheduled_for || c.created_at)}</Td><Td>{c.sent}</Td><Td>{c.failed}</Td>
            <Td>{(c.status === 'scheduled' || c.status === 'sending') && <button className="underline text-sm" onClick={() => cancel(c.id)}>Cancel</button>}</Td></tr>))}</tbody></Table>
      )}
      <h3 className="font-bold mt-8 mb-2">Subscribers</h3>
      {subs.data && <p className="text-sm text-brand-muted mb-2">{subs.data.counts.sendable} can be emailed, {subs.data.counts.noConsent} have no recorded consent (never emailed), {subs.data.counts.unsubscribed} unsubscribed.</p>}
      <select className="input mb-3" value={filter} onChange={e => { setPage(0); setFilter(e.target.value); }} aria-label="Subscriber filter"><option value="">All</option><option value="consented">Can be emailed</option><option value="no_consent">No consent recorded</option><option value="unsubscribed">Unsubscribed</option></select>
      <State loading={subs.loading && !subs.data} error={subs.error} empty={!!subs.data && subs.data.rows.length === 0} onRetry={subs.reload} />
      {subs.data && subs.data.rows.length > 0 && (<>
        <Table><thead><tr><Th>Email</Th><Th>Source</Th><Th>Consent given</Th><Th>Status</Th></tr></thead>
          <tbody>{subs.data.rows.map((s: any) => (<tr key={s.id}><Td>{s.email}</Td><Td>{s.consent_source || s.source || ''}</Td><Td>{s.consent_at ? fmtDate(s.consent_at) : 'Not recorded'}</Td>
            <Td>{s.unsubscribed_at ? <Badge tone="gray">Unsubscribed</Badge> : s.consent_at ? <Badge tone="green">Can email</Badge> : <Badge tone="amber">No consent</Badge>}</Td></tr>))}</tbody></Table>
        <Pager page={page} pageSize={subs.data.pageSize} total={subs.data.total} onPage={setPage} />
      </>)}
    </div>
  );
}

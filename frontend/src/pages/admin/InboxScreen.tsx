import React, { useState } from 'react';
import { adminCall, fmtDate } from './adminApi';
import { useAdminList } from './useAdminList';
import { Badge, ConfirmDialog, Pager, State } from './ui';

function Message({ m, replies, onChanged }: { m: any; replies: any[]; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [confirm, setConfirm] = useState(false);
  const u = m.userContext;
  const run = async (fn: () => Promise<any>) => { setBusy(true); setErr(''); try { await fn(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  return (
    <div className="card p-4 mb-3">
      <button className="w-full text-left" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <div className="flex items-center justify-between gap-2">
          <p className="font-semibold text-brand-dark">{m.name} <span className="font-normal text-brand-muted">{m.email}</span></p>
          <span className="flex items-center gap-2">{u && <Badge tone="gray">Customer</Badge>}<Badge tone={m.status === 'new' ? 'amber' : 'green'}>{m.status}</Badge></span>
        </div>
        <p className="text-sm text-brand-muted">{m.subject || 'No subject'}, {fmtDate(m.created_at)}</p>
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          <p className="text-sm whitespace-pre-wrap bg-gray-50 rounded-lg p-3">{m.message}</p>
          {u ? <p className="text-xs text-brand-muted">Account: {u.first_name || 'No name'}, {u.subscription_tier} plan, {u.posts_published} published posts, joined {fmtDate(u.created_at)}, last active {fmtDate(u.last_active_at)}{u.suspended_at ? ', suspended' : ''}.</p>
            : <p className="text-xs text-brand-muted">No account uses this email address.</p>}
          {m.reply_text && <div className="text-sm border-l-4 border-purple-200 pl-3"><p className="text-xs text-brand-muted">Replied {fmtDate(m.replied_at)}</p><p className="whitespace-pre-wrap">{m.reply_text}</p></div>}
          <div>
            <div className="flex flex-wrap gap-2 mb-2">
              <button className="px-3 py-1.5 border rounded-lg text-sm" disabled={busy} onClick={() => run(async () => { const r = await adminCall('inbox-draft', { id: m.id }); setText(r.draft); })}>{busy ? 'Working...' : 'Draft a reply with AI'}</button>
              <select className="input !py-1.5 text-sm" aria-label="Saved reply" value="" onChange={e => { const r = replies.find(x => String(x.id) === e.target.value); if (r) setText(r.body); }}>
                <option value="">Saved replies</option>{replies.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}
              </select>
            </div>
            <textarea className="input w-full" rows={5} value={text} onChange={e => setText(e.target.value)} placeholder="Write a reply, or draft one above. Nothing is sent until you press Send." maxLength={3000} aria-label="Reply" />
            {err && <p className="text-sm text-red-600 mt-1" role="alert">{err}</p>}
            <div className="flex gap-3 mt-2">
              <button className="btn-primary !py-2 !px-4" disabled={busy || text.trim().length < 5} onClick={() => setConfirm(true)}>Send reply</button>
              <button className="underline text-sm" disabled={busy} onClick={() => run(async () => { await adminCall('inbox-status', { id: m.id, status: m.status === 'new' ? 'handled' : 'new' }); onChanged(); })}>{m.status === 'new' ? 'Mark handled' : 'Reopen'}</button>
            </div>
          </div>
        </div>
      )}
      {confirm && (
        <ConfirmDialog title="Send this reply" confirmLabel="Send" busy={busy} onCancel={() => setConfirm(false)}
          onConfirm={() => run(async () => { await adminCall('inbox-reply', { id: m.id, text }); setConfirm(false); setText(''); onChanged(); })}>
          <p>This emails <strong>{m.email}</strong> from hello@eclatale.com. Replies go to info@eclatale.com.</p>
          <p className="whitespace-pre-wrap bg-gray-50 rounded p-2 max-h-48 overflow-auto">{text}</p>
          {err && <p className="text-red-600" role="alert">{err}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}

function SavedReplyRow({ r, onChanged }: { r: any; onChanged: () => void }) {
  const [title, setTitle] = useState(r.title); const [body, setBody] = useState(r.body);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [del, setDel] = useState(false);
  const dirty = title !== r.title || body !== r.body;
  const run = async (fn: () => Promise<any>) => { setBusy(true); setErr(''); try { await fn(); onChanged(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  return (
    <div className="border border-gray-100 rounded-lg p-3 mb-2">
      <input className="input w-full mb-2" value={title} onChange={e => setTitle(e.target.value)} maxLength={80} aria-label="Saved reply title" />
      <textarea className="input w-full" rows={3} value={body} onChange={e => setBody(e.target.value)} maxLength={3000} aria-label="Saved reply text" />
      {err && <p className="text-sm text-red-600 mt-1" role="alert">{err}</p>}
      <div className="flex gap-3 mt-2">
        <button className="btn-primary !py-1.5 !px-4" disabled={busy || !dirty || !title.trim() || !body.trim()} onClick={() => run(() => adminCall('saved-reply-update', { id: r.id, title, body }))}>Save</button>
        <button className="underline text-sm text-red-700" disabled={busy} onClick={() => setDel(true)}>Delete</button>
      </div>
      {del && (
        <ConfirmDialog title="Delete this saved reply" confirmLabel="Delete" danger busy={busy} onCancel={() => setDel(false)} onConfirm={() => run(async () => { await adminCall('saved-reply-delete', { id: r.id }); setDel(false); })}>
          <p>The saved reply <strong>{r.title}</strong> will be removed. Messages already sent are not affected.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function SavedReplies({ replies, onChanged }: { replies: any[]; onChanged: () => void }) {
  const [title, setTitle] = useState(''); const [body, setBody] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const add = async () => { setBusy(true); setErr(''); try { await adminCall('saved-reply-add', { title, body }); setTitle(''); setBody(''); onChanged(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  return (
    <details className="card p-4 mb-4">
      <summary className="font-semibold cursor-pointer">Saved replies ({replies.length})</summary>
      <div className="mt-3">
        {replies.map(r => <SavedReplyRow key={`${r.id}:${r.title}:${r.body}`} r={r} onChanged={onChanged} />)}
        <div className="border border-dashed border-gray-300 rounded-lg p-3">
          <p className="text-sm font-semibold mb-2">Add a saved reply</p>
          <input className="input w-full mb-2" placeholder="Title" value={title} onChange={e => setTitle(e.target.value)} maxLength={80} aria-label="New saved reply title" />
          <textarea className="input w-full" rows={3} placeholder="Text" value={body} onChange={e => setBody(e.target.value)} maxLength={3000} aria-label="New saved reply text" />
          {err && <p className="text-sm text-red-600 mt-1" role="alert">{err}</p>}
          <button className="btn-primary !py-1.5 !px-4 mt-2" disabled={busy || !title.trim() || !body.trim()} onClick={add}>Add</button>
        </div>
      </div>
    </details>
  );
}

export default function InboxScreen() {
  const [status, setStatus] = useState('new'); const [page, setPage] = useState(0); const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('inbox-list', { status, page, rev });
  return (
    <div>
      <div className="flex items-center gap-3 mb-3">
        <select className="input" value={status} onChange={e => { setPage(0); setStatus(e.target.value); }} aria-label="Status"><option value="new">New</option><option value="handled">Handled</option><option value="">All</option></select>
        {data && <span className="text-sm text-brand-muted">{data.newCount} new</span>}
      </div>
      {data && <SavedReplies replies={data.savedReplies} onChanged={() => setRev(r => r + 1)} />}
      <State loading={loading && !data} error={error} empty={!!data && data.rows.length === 0} onRetry={reload} />
      {data && data.rows.map((m: any) => <Message key={m.id} m={m} replies={data.savedReplies} onChanged={() => setRev(r => r + 1)} />)}
      {data && data.rows.length > 0 && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </div>
  );
}

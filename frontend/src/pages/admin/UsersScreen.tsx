import React, { useState } from 'react';
import { adminCall, downloadCsv, fmtDate, toCsv } from './adminApi';
import { useAdminList } from './useAdminList';
import UserActions from './UserActions';
import { Badge, Pager, State, Table, Td, Th } from './ui';

export function UserDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [rev, setRev] = useState(0);
  const { data, loading, error, reload } = useAdminList<any>('user-detail', { userId: id, rev });
  const [note, setNote] = useState(''); const [tag, setTag] = useState(''); const [msg, setMsg] = useState('');
  const act = async (op: string, params: Record<string, unknown>, reset: () => void) => {
    setMsg('');
    try { await adminCall(op, { userId: id, ...params }); reset(); setRev(r => r + 1); } catch (e: any) { setMsg(e.message); }
  };
  const u = data?.user;
  return (
    <div>
      <button className="text-sm underline mb-4" onClick={onBack}>Back to users</button>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {u && (
        <div className="space-y-4">
          <div className="card p-4">
            <h3 className="text-xl font-extrabold text-brand-dark">{[u.first_name, u.last_name].filter(Boolean).join(' ') || u.email}</h3>
            <p className="text-sm text-brand-muted">{u.email}{u.company_name ? `, ${u.company_name}` : ''}</p>
            <div className="flex flex-wrap gap-2 mt-3">
              <Badge tone={u.subscription_tier === 'free' ? 'gray' : 'green'}>Plan: {u.subscription_tier}</Badge>
              <Badge tone="gray">Status: {u.subscription_status}</Badge>
              <Badge tone={u.linkedin_connected ? 'green' : 'gray'}>LinkedIn {u.linkedin_connected ? 'connected' : 'not connected'}</Badge>
              {u.access_role !== 'user' && <Badge tone="amber">{u.access_role}</Badge>}
              {u.suspended_at && <Badge tone="amber">Suspended</Badge>}
              {u.deleted_at && <Badge tone="red">Deleted</Badge>}
            </div>
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 text-sm">
              <div><dt className="text-brand-muted">Signed up</dt><dd>{fmtDate(u.created_at)}</dd></div>
              <div><dt className="text-brand-muted">Last active</dt><dd>{fmtDate(u.last_active_at)}</dd></div>
              {data.appOpens && (
                <div><dt className="text-brand-muted">Opened the app</dt>
                  <dd>{data.appOpens.days14} of the last 14 days{data.appOpens.estimatedDays > 0 ? <span className="block text-xs text-brand-muted">{data.appOpens.estimatedDays} estimated from posts and sign ins</span> : null}</dd></div>
              )}
              <div><dt className="text-brand-muted">Posts published</dt><dd>{u.posts_published} of {u.posts_total}</dd></div>
              <div><dt className="text-brand-muted">Trial ends</dt><dd>{u.trial_ends_at ? fmtDate(u.trial_ends_at) : 'No trial'}</dd></div>
            </dl>
          </div>

          <UserActions user={u} onDone={() => setRev(r => r + 1)} />

          <div className="card p-4">
            <h4 className="font-bold mb-2">Tags</h4>
            <div className="flex flex-wrap gap-2 mb-3">
              {u.tags.length === 0 && <span className="text-sm text-brand-muted">No tags.</span>}
              {u.tags.map((t: string) => (
                <span key={t} className="inline-flex items-center gap-1 bg-purple-50 text-sm px-2 py-0.5 rounded-full">{t}
                  <button aria-label={`Remove tag ${t}`} className="text-brand-muted" onClick={() => act('tag-remove', { tag: t }, () => {})}>x</button></span>
              ))}
            </div>
            <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (tag.trim()) act('tag-add', { tag }, () => setTag('')); }}>
              <input className="input flex-1" value={tag} onChange={e => setTag(e.target.value)} placeholder="Add a tag" maxLength={40} />
              <button className="btn-primary !py-2 !px-4">Add</button>
            </form>
          </div>

          <div className="card p-4">
            <h4 className="font-bold mb-2">Notes</h4>
            <form className="mb-3" onSubmit={e => { e.preventDefault(); if (note.trim()) act('note-add', { body: note }, () => setNote('')); }}>
              <textarea className="input w-full mb-2" rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Add a note for the team" maxLength={4000} />
              <button className="btn-primary !py-2 !px-4">Save note</button>
            </form>
            {msg && <p className="text-sm text-red-600 mb-2" role="alert">{msg}</p>}
            {data.notes.length === 0 ? <p className="text-sm text-brand-muted">No notes yet.</p> : data.notes.map((n: any) => (
              <div key={n.id} className="border-t border-gray-100 py-2 text-sm"><p>{n.body}</p><p className="text-xs text-brand-muted">{fmtDate(n.created_at)}</p></div>
            ))}
          </div>

          <div className="card p-4">
            <h4 className="font-bold mb-2">Recent activity</h4>
            {data.timeline.length === 0 ? <p className="text-sm text-brand-muted">No activity yet.</p> : (
              <ul className="text-sm space-y-1">{data.timeline.map((t: any, i: number) => (
                <li key={i}><span className="text-brand-muted">{fmtDate(t.at)}</span> {t.kind}{t.detail ? `: ${t.detail}` : ''}</li>
              ))}</ul>
            )}
          </div>
          <p className="text-xs text-brand-muted">{data.aiCost} Credits arrive with the AI usage ledger.</p>
        </div>
      )}
    </div>
  );
}

export default function UsersScreen() {
  const [f, setF] = useState({ search: '', plan: '', linkedin: '', activity: '', tag: '', sort: 'created_at', dir: 'desc' });
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState('');
  const [exportErr, setExportErr] = useState('');
  const { data, loading, error, reload } = useAdminList<any>('users-list', { ...f, page });
  const set = (k: string, v: string) => { setPage(0); setF(prev => ({ ...prev, [k]: v })); };

  if (openId) return <UserDetail id={openId} onBack={() => setOpenId('')} />;

  const exportCsv = async () => {
    setExportErr('');
    try {
      const all = await adminCall<any>('users-list', { ...f, export: true });
      downloadCsv('eclatale-users.csv', toCsv(all.rows, ['email', 'first_name', 'last_name', 'company_name', 'subscription_tier', 'subscription_status', 'linkedin_connected', 'posts_published', 'created_at', 'last_active_at', 'tags']));
    } catch (e: any) { setExportErr(e.message); }
  };

  return (
    <div>
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-2 mb-3">
        <input className="input col-span-2" placeholder="Search name, email or company" value={f.search} onChange={e => set('search', e.target.value)} aria-label="Search users" />
        <select className="input" value={f.plan} onChange={e => set('plan', e.target.value)} aria-label="Plan"><option value="">All plans</option><option value="free">Free</option><option value="individual">Individual</option></select>
        <select className="input" value={f.linkedin} onChange={e => set('linkedin', e.target.value)} aria-label="LinkedIn"><option value="">LinkedIn: any</option><option value="yes">Connected</option><option value="no">Not connected</option></select>
        <select className="input" value={f.activity} onChange={e => set('activity', e.target.value)} aria-label="Activity"><option value="">Activity: any</option><option value="active">Active in 30 days</option><option value="inactive">Inactive</option></select>
        <input className="input" placeholder="Tag" value={f.tag} onChange={e => set('tag', e.target.value.toLowerCase())} aria-label="Tag" />
      </div>
      <div className="flex items-center gap-3 mb-3 text-sm">
        <label>Sort <select className="input !py-1" value={f.sort} onChange={e => set('sort', e.target.value)}><option value="created_at">Signup date</option><option value="last_active_at">Last active</option><option value="posts_published">Posts published</option><option value="email">Email</option></select></label>
        <button className="underline" onClick={() => set('dir', f.dir === 'desc' ? 'asc' : 'desc')}>{f.dir === 'desc' ? 'Newest first' : 'Oldest first'}</button>
        <button className="ml-auto underline" onClick={exportCsv}>Export CSV</button>
      </div>
      {exportErr && <p className="text-sm text-red-600 mb-2" role="alert">{exportErr}</p>}
      <State loading={loading && !data} error={error} empty={!!data && data.rows.length === 0} onRetry={reload} />
      {data && data.rows.length > 0 && (
        <>
          <Table>
            <thead><tr><Th>User</Th><Th>Plan</Th><Th>LinkedIn</Th><Th>Posts</Th><Th>Signed up</Th><Th>Last active</Th></tr></thead>
            <tbody>{data.rows.map((u: any) => (
              <tr key={u.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => setOpenId(u.id)}>
                <Td><button className="text-left font-semibold underline" onClick={e => { e.stopPropagation(); setOpenId(u.id); }}>{[u.first_name, u.last_name].filter(Boolean).join(' ') || u.email}</button><div className="text-xs text-brand-muted">{u.email}</div>
                  {u.tags.map((t: string) => <span key={t} className="mr-1 text-[11px] bg-purple-50 px-1.5 rounded">{t}</span>)}</Td>
                <Td><Badge tone={u.subscription_tier === 'free' ? 'gray' : 'green'}>{u.subscription_tier}</Badge></Td>
                <Td>{u.linkedin_connected ? <Badge tone="green">Connected</Badge> : <Badge tone="gray">No</Badge>}</Td>
                <Td>{u.posts_published}</Td>
                <Td>{fmtDate(u.created_at)}</Td>
                <Td>{fmtDate(u.last_active_at)}</Td>
              </tr>))}</tbody>
          </Table>
          <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
}

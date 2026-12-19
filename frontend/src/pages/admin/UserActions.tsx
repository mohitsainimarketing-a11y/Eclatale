import React, { useState } from 'react';
import { adminCall, getAdminRole } from './adminApi';
import { getSupabase } from '../../lib/getSupabase';
import { ConfirmDialog } from './ui';

type Pending = null | { kind: 'plan' | 'trial' | 'suspend' | 'unsuspend' | 'welcome' | 'role' | 'delete' | 'signout' };

/** Account actions. Each one asks for confirmation, states what will happen, and is written to the audit log by the server. */
export default function UserActions({ user, onDone }: { user: any; onDone: () => void }) {
  const isAdmin = getAdminRole() === 'admin';
  const [pending, setPending] = useState<Pending>(null);
  const [reason, setReason] = useState(''); const [tier, setTier] = useState(user.subscription_tier === 'free' ? 'individual' : 'free');
  const [days, setDays] = useState(7); const [role, setRole] = useState('support'); const [mfa, setMfa] = useState('');
  const [typed, setTyped] = useState(''); const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [ok, setOk] = useState('');

  const open = async (kind: NonNullable<Pending>['kind']) => {
    setErr(''); setOk(''); setReason(''); setTyped(''); setMfa(''); setPreview(null); setPending({ kind });
    if (kind === 'delete') { try { setPreview(await adminCall('user-delete-preview', { userId: user.id })); } catch (e: any) { setErr(e.message); } }
  };
  const close = () => { if (!busy) setPending(null); };

  const reauth = async () => {
    const supabase = await getSupabase();
    const f = await supabase.auth.mfa.listFactors();
    const totp = f.data?.totp?.find(x => x.status === 'verified');
    if (!totp) throw new Error('No authenticator found');
    const ch = await supabase.auth.mfa.challenge({ factorId: totp.id });
    if (ch.error) throw new Error(ch.error.message);
    const v = await supabase.auth.mfa.verify({ factorId: totp.id, challengeId: ch.data.id, code: mfa.trim() });
    if (v.error) throw new Error('That code did not work');
  };

  const run = async () => {
    if (!pending) return;
    setBusy(true); setErr('');
    try {
      const id = user.id;
      let r: any;
      if (pending.kind === 'plan') r = await adminCall('user-plan', { userId: id, tier, reason });
      if (pending.kind === 'trial') r = await adminCall('user-trial-extend', { userId: id, days, reason });
      if (pending.kind === 'suspend') r = await adminCall('user-suspend', { userId: id, reason });
      if (pending.kind === 'unsuspend') r = await adminCall('user-unsuspend', { userId: id, reason });
      if (pending.kind === 'welcome') r = await adminCall('user-resend-welcome', { userId: id });
      if (pending.kind === 'role') { await reauth(); r = await adminCall('user-set-role', { userId: id, role }); }
      if (pending.kind === 'delete') r = await adminCall('user-delete', { userId: id, confirmEmail: typed });
      if (pending.kind === 'signout') r = await adminCall('user-sign-out', { userId: id });
      setOk(pending.kind === 'signout' ? `Signed out of ${r.revoked} session${r.revoked === 1 ? '' : 's'}.` : pending.kind === 'suspend' ? `Suspended. ${r.pausedPosts} scheduled post${r.pausedPosts === 1 ? '' : 's'} paused.` : 'Done.');
      setPending(null); onDone();
    } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };

  const needsReason = pending && ['plan', 'trial', 'suspend', 'unsuspend'].includes(pending.kind);
  const disabled = !!(needsReason && reason.trim().length < 3) || (pending?.kind === 'role' && mfa.trim().length < 6) || (pending?.kind === 'delete' && typed.trim().toLowerCase() !== String(user.email).toLowerCase());
  const deleted = !!user.deleted_at;
  const btn = 'px-3 py-1.5 border rounded-lg text-sm hover:bg-gray-50 disabled:opacity-40';

  return (
    <div className="card p-4">
      <h4 className="font-bold mb-2">Actions</h4>
      {deleted && <p className="text-sm text-red-700 mb-2">This account is deleted and is kept for 30 days before removal.</p>}
      {user.suspended_at && !deleted && <p className="text-sm text-amber-700 mb-2">Suspended. Sign in is blocked, scheduled posts and emails are paused.</p>}
      <div className="flex flex-wrap gap-2">
        <button className={btn} disabled={deleted} onClick={() => open('welcome')}>Resend welcome email</button>
        {isAdmin && <>
          <button className={btn} disabled={deleted} onClick={() => open('plan')}>Change plan</button>
          <button className={btn} disabled={deleted} onClick={() => open('trial')}>Extend trial</button>
          {user.suspended_at ? <button className={btn} disabled={deleted} onClick={() => open('unsuspend')}>Unsuspend</button> : <button className={btn} disabled={deleted} onClick={() => open('suspend')}>Suspend</button>}
          <button className={btn} disabled={deleted} onClick={() => open('role')}>Set role</button>
          <button className={btn} disabled={deleted} onClick={() => open('signout')}>Sign out everywhere</button>
          <button className={`${btn} !text-red-700 !border-red-300`} disabled={deleted} onClick={() => open('delete')}>Delete account</button>
        </>}
      </div>
      {ok && <p className="text-sm text-green-700 mt-2" role="status">{ok}</p>}
      {err && !pending && <p className="text-sm text-red-600 mt-2" role="alert">{err}</p>}

      {pending && (
        <ConfirmDialog busy={busy} disabled={disabled} danger={['suspend', 'delete'].includes(pending.kind)} onCancel={close} onConfirm={run}
          title={{ plan: 'Change plan', trial: 'Extend trial', suspend: 'Suspend this user', unsuspend: 'Unsuspend this user', welcome: 'Resend welcome email', role: 'Set role', delete: 'Delete this account', signout: 'Sign out everywhere' }[pending.kind]}
          confirmLabel={{ plan: 'Change plan', trial: 'Extend trial', suspend: 'Suspend', unsuspend: 'Unsuspend', welcome: 'Send email', role: 'Set role', delete: 'Delete account', signout: 'Sign out' }[pending.kind]}>
          <p className="font-semibold">{user.email}</p>
          {pending.kind === 'plan' && <>
            <select className="input w-full" value={tier} onChange={e => setTier(e.target.value)} aria-label="New plan"><option value="free">Free</option><option value="individual">Individual</option></select>
            <p className="text-brand-muted">This is a manual change in our database. It does not create or cancel anything in Stripe.</p></>}
          {pending.kind === 'trial' && <>
            <label className="block">Days to add <input type="number" min={1} max={60} className="input w-24 ml-2" value={days} onChange={e => setDays(Number(e.target.value))} /></label></>}
          {pending.kind === 'suspend' && <p>They cannot sign in, their scheduled posts are paused, and they get no emails until you unsuspend them.</p>}
          {pending.kind === 'unsuspend' && <p>They can sign in again. Paused posts go back to scheduled. Any whose time has passed wait for the user to approve them.</p>}
          {pending.kind === 'welcome' && <p>The welcome email is sent again now.</p>}
          {pending.kind === 'signout' && <p>Every device and browser they are signed in on is signed out. They can sign in again with their password. To block sign in, suspend the account instead.</p>}
          {pending.kind === 'role' && <>
            <select className="input w-full" value={role} onChange={e => setRole(e.target.value)} aria-label="New role"><option value="user">User</option><option value="support">Support</option><option value="admin">Admin</option></select>
            <p>Admins can do everything. Support can view users and resend emails. Enter your authenticator code to confirm.</p>
            <input className="input w-full" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6 digit code" value={mfa} onChange={e => setMfa(e.target.value)} /></>}
          {pending.kind === 'delete' && (preview ? <>
            <p>This will:</p><ul className="list-disc pl-5">{preview.willDo.map((l: string) => <li key={l}>{l}</li>)}</ul>
            <p>Type their email to confirm.</p>
            <input className="input w-full" value={typed} onChange={e => setTyped(e.target.value)} placeholder={user.email} autoComplete="off" /></> : <p>Loading what will be deleted...</p>)}
          {needsReason && <input className="input w-full" value={reason} onChange={e => setReason(e.target.value)} placeholder="Reason (saved in the audit log)" maxLength={500} />}
          {err && <p className="text-red-600" role="alert">{err}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}

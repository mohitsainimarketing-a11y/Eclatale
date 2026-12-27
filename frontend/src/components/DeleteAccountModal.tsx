import React, { useState } from 'react';
import { apiFetch } from '../lib/apiFetch';
import { getSupabase } from '../lib/getSupabase';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();

/**
 * Self-serve account deletion. The server checks the typed email again, so this screen is a convenience and not
 * the safeguard. On success the person is signed out and sent to the home page.
 */
export default function DeleteAccountModal({ email, onClose }: { email: string; onClose: () => void }) {
  const [typed, setTyped] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const matches = !!email && typed.trim().toLowerCase() === email.toLowerCase();

  const submit = async () => {
    if (!matches || busy) return;
    setBusy(true); setErr('');
    try {
      const res = await apiFetch(`${API_URL}/api/account/delete`, { method: 'POST', body: JSON.stringify({ confirmEmail: typed.trim() }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) { setErr(out.error || 'We could not delete your account. Nothing was changed. Please try again or contact us.'); setBusy(false); return; }
      try { const supabase = await getSupabase(); await supabase.auth.signOut(); } catch { /* sign in is already blocked on the server */ }
      window.location.href = '/?account_deleted=1';
    } catch {
      setErr('We could not reach the server. Nothing was changed. Please try again.'); setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-5" role="dialog" aria-modal="true" aria-labelledby="delete-title">
      <div className="card p-6 max-w-md w-full animate-slideUp">
        <h3 id="delete-title" className="text-lg font-bold text-brand-dark mb-2">Delete your account?</h3>
        <p className="text-sm text-brand-muted mb-3">This signs you out and removes your account. Here is what happens:</p>
        <ul className="text-sm text-brand-dark list-disc pl-5 space-y-1.5 mb-4">
          <li>Your subscription is cancelled right away and unused time is not refunded. If you are within 7 days of your first charge, request a refund first.</li>
          <li>LinkedIn is disconnected and scheduled posts are cancelled. Posts already on LinkedIn stay there.</li>
          <li>We keep your data for 30 days in case you change your mind. Email info@eclatale.com in that time and we will restore it. After that it is permanently removed.</li>
        </ul>
        <label className="block text-sm text-brand-dark mb-1" htmlFor="delete-confirm">Type your email to confirm: <strong>{email}</strong></label>
        <input id="delete-confirm" className="input w-full mb-3" value={typed} onChange={e => { setTyped(e.target.value); setErr(''); }} autoComplete="off" disabled={busy} />
        {err && <p className="text-sm text-red-600 mb-3" role="alert">{err}</p>}
        <div className="flex gap-3 justify-end">
          <button onClick={onClose} className="btn-ghost text-sm" disabled={busy}>Cancel</button>
          <button onClick={submit} disabled={!matches || busy} className="text-sm font-semibold px-4 py-2 rounded-xl bg-red-600 text-white disabled:opacity-40">{busy ? 'Deleting...' : 'Delete my account'}</button>
        </div>
      </div>
    </div>
  );
}

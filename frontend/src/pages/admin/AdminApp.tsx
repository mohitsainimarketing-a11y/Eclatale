import React, { useCallback, useEffect, useState } from 'react';
import { getSupabase } from '../../lib/getSupabase';
import { adminCall, setAdminRole } from './adminApi';

const UsersScreen = React.lazy(() => import('./UsersScreen'));
const EmailsScreen = React.lazy(() => import('./OpsScreens').then(m => ({ default: m.EmailsScreen })));
const QueueScreen = React.lazy(() => import('./OpsScreens').then(m => ({ default: m.QueueScreen })));
const HealthScreen = React.lazy(() => import('./HealthScreen'));
const InboxScreen = React.lazy(() => import('./InboxScreen'));
const RequestsScreen = React.lazy(() => import('./RequestsScreen'));
const FeedbackScreen = React.lazy(() => import('./FeedbackScreen'));
const AiQualityScreen = React.lazy(() => import('./AiQualityScreen'));
const NewsletterScreen = React.lazy(() => import('./NewsletterScreen'));
const OverviewScreen = React.lazy(() => import('./OverviewScreen'));
const TrafficScreen = React.lazy(() => import('./TrafficScreen'));
const AiCostScreen = React.lazy(() => import('./AiCostScreen'));
const RevenueScreen = React.lazy(() => import('./RevenueScreen'));
const FlagsScreen = React.lazy(() => import('./FlagsScreen'));
const PlansScreen = React.lazy(() => import('./PlansScreen'));
const AnnouncementsScreen = React.lazy(() => import('./AnnouncementsScreen'));
const UserHealthScreen = React.lazy(() => import('./InsightsScreens').then(m => ({ default: m.UserHealthScreen })));
const SegmentsScreen = React.lazy(() => import('./InsightsScreens').then(m => ({ default: m.SegmentsScreen })));
const CohortsScreen = React.lazy(() => import('./InsightsScreens').then(m => ({ default: m.CohortsScreen })));
const AlertsScreen = React.lazy(() => import('./AlertsScreen'));
const SecurityScreen = React.lazy(() => import('./SecurityScreen'));
const AuditScreen = React.lazy(() => import('./OpsScreens').then(m => ({ default: m.AuditScreen })));

type Gate = 'loading' | 'signin' | 'denied' | 'enroll' | 'challenge' | 'ready' | 'error';

const NAV: { label: string; live: boolean }[] = [
  { label: 'Overview', live: true }, { label: 'Users', live: true }, { label: 'Publishing queue', live: true },
  { label: 'System health', live: true }, { label: 'Emails', live: true }, { label: 'Newsletter', live: true },
  { label: 'Traffic', live: true }, { label: 'Revenue', live: true }, { label: 'AI cost', live: true }, { label: 'Feature flags', live: true }, { label: 'Plans', live: true }, { label: 'Announcements', live: true }, { label: 'Cohorts', live: true }, { label: 'Health scores', live: true }, { label: 'Segments', live: true }, { label: 'Alerts', live: true }, { label: 'Security', live: true }, { label: 'Inbox', live: true }, { label: 'Feedback', live: true }, { label: 'AI quality', live: true }, { label: 'Data requests', live: true },
  { label: 'Audit log', live: true },
];

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen gradient-bg-page flex items-center justify-center px-5"><div className="card p-6 w-full max-w-md">{children}</div></div>;
}

function MfaEnroll({ onDone }: { onDone: () => void }) {
  const [qr, setQr] = useState(''); const [factorId, setFactorId] = useState(''); const [code, setCode] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => {
    (async () => {
      const supabase = await getSupabase();
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Eclatale Admin ${new Date().toISOString().slice(0, 10)}` });
      if (error) { setErr(error.message); return; }
      setQr(data.totp.qr_code); setFactorId(data.id);
    })();
  }, []);
  const verify = async () => {
    setBusy(true); setErr('');
    const supabase = await getSupabase();
    const ch = await supabase.auth.mfa.challenge({ factorId });
    if (ch.error) { setErr(ch.error.message); setBusy(false); return; }
    const v = await supabase.auth.mfa.verify({ factorId, challengeId: ch.data.id, code: code.trim() });
    setBusy(false);
    if (v.error) setErr('That code did not work. Try the newest code.'); else onDone();
  };
  return (
    <Centered>
      <h1 className="text-xl font-extrabold text-brand-dark mb-1">Set up two factor sign in</h1>
      <p className="text-sm text-brand-muted mb-4">The admin area needs an authenticator app. Scan this code, then enter the 6 digit number it shows.</p>
      {qr ? <img src={qr} alt="Authenticator QR code" className="mx-auto w-44 h-44 mb-4" /> : <p className="text-sm text-brand-muted mb-4">Preparing your code...</p>}
      <input className="input w-full mb-3" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={e => setCode(e.target.value)} placeholder="6 digit code" />
      {err && <p className="text-sm text-red-600 mb-3" role="alert">{err}</p>}
      <button className="btn-primary w-full" disabled={busy || code.length < 6 || !factorId} onClick={verify}>{busy ? 'Checking...' : 'Turn on'}</button>
    </Centered>
  );
}

function MfaChallenge({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const verify = async () => {
    setBusy(true); setErr('');
    const supabase = await getSupabase();
    const factors = await supabase.auth.mfa.listFactors();
    const totp = factors.data?.totp?.[0];
    if (!totp) { setErr('No authenticator found.'); setBusy(false); return; }
    const ch = await supabase.auth.mfa.challenge({ factorId: totp.id });
    if (ch.error) { setErr(ch.error.message); setBusy(false); return; }
    const v = await supabase.auth.mfa.verify({ factorId: totp.id, challengeId: ch.data.id, code: code.trim() });
    setBusy(false);
    if (v.error) setErr('That code did not work. Try the newest code.'); else onDone();
  };
  return (
    <Centered>
      <h1 className="text-xl font-extrabold text-brand-dark mb-1">Enter your code</h1>
      <p className="text-sm text-brand-muted mb-4">Open your authenticator app and type the 6 digit number.</p>
      <input className="input w-full mb-3" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code}
        onChange={e => setCode(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && code.length === 6) verify(); }} placeholder="6 digit code" />
      {err && <p className="text-sm text-red-600 mb-3" role="alert">{err}</p>}
      <button className="btn-primary w-full" disabled={busy || code.length < 6} onClick={verify}>{busy ? 'Checking...' : 'Continue'}</button>
    </Centered>
  );
}

export default function AdminApp() {
  const [gate, setGate] = useState<Gate>('loading');
  const [role, setRole] = useState('');
  const [section, setSection] = useState('Overview');
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    const m = document.createElement('meta'); m.name = 'robots'; m.content = 'noindex, nofollow'; document.head.appendChild(m);
    return () => { document.head.removeChild(m); };
  }, []);

  const check = useCallback(async () => {
    setGate('loading');
    try {
      const supabase = await getSupabase();
      const { data } = await supabase.auth.getSession();
      if (!data.session) { setGate('signin'); return; }
      const me = await adminCall<{ role: string; mfaVerified: boolean }>('me');
      setRole(me.role); setAdminRole(me.role);
      if (me.mfaVerified) { setGate('ready'); return; }
      const factors = await supabase.auth.mfa.listFactors();
      setGate(factors.data?.totp?.some(f => f.status === 'verified') ? 'challenge' : 'enroll');
    } catch (e: any) {
      if (e.status === 401) setGate('signin');
      else if (e.status === 404) setGate('denied');
      else setGate('error');
    }
  }, []);
  useEffect(() => { check(); }, [check]);

  if (gate === 'loading') return <Centered><p className="text-sm text-brand-muted" role="status">Checking access...</p></Centered>;
  if (gate === 'signin') return <Centered><h1 className="text-xl font-extrabold text-brand-dark mb-2">Sign in required</h1><a className="btn-primary inline-block" href="/login">Sign in</a></Centered>;
  if (gate === 'denied') return <Centered><h1 className="text-xl font-extrabold text-brand-dark mb-2">Page not found</h1><a className="text-sm underline" href="/">Back to Eclatale</a></Centered>;
  if (gate === 'error') return <Centered><p className="text-sm text-red-600 mb-3" role="alert">Something went wrong. Try again.</p><button className="btn-primary" onClick={check}>Retry</button></Centered>;
  if (gate === 'enroll') return <MfaEnroll onDone={check} />;
  if (gate === 'challenge') return <MfaChallenge onDone={check} />;

  return (
    <div className="min-h-screen gradient-bg-page">
      <header className="bg-white border-b border-gray-200 px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button className="lg:hidden text-sm font-semibold" aria-expanded={menu} aria-controls="admin-nav" onClick={() => setMenu(m => !m)}>Menu</button>
          <h1 className="text-lg font-extrabold text-brand-dark">Eclatale Admin</h1>
        </div>
        <span className="text-xs font-semibold text-brand-muted uppercase">{role}</span>
      </header>
      <div className="lg:flex">
        <nav id="admin-nav" aria-label="Admin sections" className={`${menu ? 'block' : 'hidden'} lg:block bg-white lg:min-h-screen lg:w-56 border-r border-gray-200 p-3`}>
          <ul className="space-y-1">
            {NAV.map(n => (
              <li key={n.label}>
                <button disabled={!n.live} onClick={() => { setSection(n.label); setMenu(false); }}
                  aria-current={section === n.label ? 'page' : undefined}
                  className={`w-full text-left text-sm px-3 py-2 rounded-lg ${section === n.label ? 'bg-purple-50 font-bold text-brand-dark' : n.live ? 'text-brand-dark hover:bg-gray-50' : 'text-gray-400 cursor-not-allowed'}`}>
                  {n.label}{!n.live && <span className="ml-2 text-[10px] uppercase">Soon</span>}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <main className="flex-1 p-4 lg:p-8 max-w-5xl">
          <h2 className="text-2xl font-extrabold text-brand-dark mb-4">{section}</h2>
          <React.Suspense fallback={<p className="text-sm text-brand-muted" role="status">Loading...</p>}>
            {section === 'Overview' && <OverviewScreen goTo={setSection} />}
            {section === 'Traffic' && <TrafficScreen />}
            {section === 'Revenue' && <RevenueScreen />}
            {section === 'AI cost' && <AiCostScreen />}
            {section === 'Feature flags' && <FlagsScreen />}
            {section === 'Plans' && <PlansScreen />}
            {section === 'Announcements' && <AnnouncementsScreen />}
            {section === 'Cohorts' && <CohortsScreen />}
            {section === 'Health scores' && <UserHealthScreen />}
            {section === 'Segments' && <SegmentsScreen />}
            {section === 'Alerts' && <AlertsScreen />}
            {section === 'Security' && <SecurityScreen />}
            {section === 'Users' && <UsersScreen />}
            {section === 'Publishing queue' && <QueueScreen />}
            {section === 'System health' && <HealthScreen />}
            {section === 'Inbox' && <InboxScreen />}
            {section === 'Feedback' && <FeedbackScreen />}
            {section === 'AI quality' && <AiQualityScreen />}
            {section === 'Data requests' && <RequestsScreen />}
            {section === 'Newsletter' && <NewsletterScreen />}
            {section === 'Emails' && <EmailsScreen />}
            {section === 'Audit log' && <AuditScreen />}
          </React.Suspense>
        </main>
      </div>
    </div>
  );
}

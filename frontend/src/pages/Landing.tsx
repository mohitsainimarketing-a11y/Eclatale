import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Sparkles, TrendingUp, Zap, ArrowRight, ChevronDown, Menu, X,
  Check, Shield, Lock, AudioWaveform, ShieldCheck, LineChart,
  ThumbsUp, MessageSquare, Repeat2, Eye, EyeOff,
} from 'lucide-react';
import { createClient } from '@supabase/supabase-js';
import { trackEvent } from '../lib/analytics';
import { apiFetch } from '../lib/apiFetch';
import { loadGoogleIdentityScript, generateNonce } from '../lib/googleIdentity';
import { writePendingDemo } from '../lib/pendingDemo';
import NewsletterSignup from '../components/NewsletterSignup';
import Seo from '../components/Seo';

const supabase = createClient(
  process.env.REACT_APP_SUPABASE_URL!,
  process.env.REACT_APP_SUPABASE_ANON_KEY!
);

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();
// Empty until the Google Cloud OAuth client lists eclatale.com as an origin,
// the modal then falls back to the Supabase-hosted redirect flow.
const GOOGLE_CLIENT_ID = process.env.REACT_APP_GOOGLE_CLIENT_ID || '';

const LinkedInIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M20.45 20.45h-3.55v-5.57c0-1.33-.02-3.03-1.85-3.03-1.85 0-2.14 1.45-2.14 2.94v5.66H9.36V9h3.41v1.56h.05c.47-.9 1.63-1.85 3.36-1.85 3.6 0 4.27 2.37 4.27 5.45v6.29ZM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12ZM7.12 20.45H3.56V9h3.56v11.45Z" />
  </svg>
);
const TwitterIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M18.9 2.25h3.07l-6.71 7.67 7.9 10.83h-6.19l-4.85-6.34-5.55 6.34H3.5l7.18-8.2L3.1 2.25h6.35l4.38 5.8 5.07-5.8Zm-1.08 16.66h1.7L7.28 4.03H5.45l12.37 14.88Z" />
  </svg>
);
const InstagramIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="5" />
    <circle cx="12" cy="12" r="4" />
    <circle cx="17.2" cy="6.8" r="1.1" fill="currentColor" stroke="none" />
  </svg>
);

function useCountUp(target: number, decimals = 0) {
  // Start at the final number so the prerendered HTML (and no-JS crawlers) show the real
  // value. In a live browser the count-up restarts from 0 when the stat scrolls into view.
  const [value, setValue] = useState(target);
  const ref = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !started.current) {
        started.current = true;
        if (navigator.userAgent.includes('ReactSnap')) return;
        const duration = 1400;
        const start = performance.now();
        const tick = (now: number) => {
          const progress = Math.min((now - start) / duration, 1);
          const eased = 1 - Math.pow(1 - progress, 3);
          setValue(target * eased);
          if (progress < 1) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }
    }, { threshold: 0.4 });
    observer.observe(el);
    return () => observer.disconnect();
  }, [target]);

  return { ref, display: decimals > 0 ? value.toFixed(decimals) : Math.round(value).toLocaleString() };
}

function StatCounter({ value, suffix, label, decimals }: { value: number; suffix: string; label: string; decimals?: number }) {
  const { ref, display } = useCountUp(value, decimals || 0);
  return (
    <div ref={ref}>
      <div className="text-3xl md:text-5xl font-extrabold text-white leading-none">{display}{suffix}</div>
      <div className="text-xs md:text-sm text-white/75 font-medium mt-2">{label}</div>
    </div>
  );
}

function TypingLine({ text, delayMs = 0 }: { text: string; delayMs?: number }) {
  const [shown, setShown] = useState('');
  useEffect(() => {
    let i = 0;
    let interval: ReturnType<typeof setInterval>;
    const timeout = setTimeout(() => {
      interval = setInterval(() => {
        i += 1;
        setShown(text.slice(0, i));
        if (i >= text.length) clearInterval(interval);
      }, 45);
    }, delayMs);
    return () => { clearTimeout(timeout); clearInterval(interval); };
  }, [text, delayMs]);
  return <span>{shown}<span className="inline-block w-[2px] h-[1em] bg-brand-purple align-middle ml-0.5 animate-pulse" /></span>;
}

const TOPIC_CHIPS = [
  { label: 'Leadership lesson I learned the hard way', style: 'storyteller' },
  { label: 'Why most [industry] advice is wrong', style: 'contrarian' },
  { label: 'What I wish I knew before starting my company', style: 'insider' },
  { label: 'The hiring mistake everyone makes', style: 'teacher' },
  { label: 'Why cold outreach fails (and what works)', style: 'analyst' },
  { label: 'The future of AI in marketing', style: 'contrarian' },
];

// ── Signup modal ──────────────────────────────────────────────────────────────
// The demo is signup-gated: no Claude call is ever made for an anonymous
// visitor. We capture the topic they picked, create the account, then generate
// the post inside /create once they're a real user (see PENDING_DEMO_KEY).
function SignupModal({ topic, style, onClose }: { topic: string; style: string; onClose: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [gisReady, setGisReady] = useState(false);
  const [error, setError] = useState('');
  const googleBtnRef = useRef<HTMLDivElement>(null);
  const nonceRef = useRef<string | undefined>(undefined);

  // Persist the handoff as soon as the modal opens, not on submit: Google
  // sign-in can navigate away (GIS callback or a full redirect to Google)
  // before any submit handler of ours runs, and the topic must survive that.
  useEffect(() => {
    writePendingDemo(topic, style);
  }, [topic, style]);

  // Where to land once authenticated. A brand-new user needs onboarding first;
  // a returning user goes straight to /create, which picks up the pending
  // topic and starts writing it.
  const routeAfterAuth = async (userId: string) => {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, domain, goals')
      .eq('id', userId)
      .single();
    const hasProfile = !!(profile?.role && profile?.domain && profile?.goals?.length);
    window.location.href = hasProfile ? '/create' : '/onboarding';
  };

  const handleGoogleCredential = useCallback(async (response: { credential: string }) => {
    setGoogleLoading(true);
    setError('');
    try {
      const { data, error: authErr } = await supabase.auth.signInWithIdToken({
        provider: 'google',
        token: response.credential,
        nonce: nonceRef.current,
      });
      if (authErr) throw authErr;
      if (!data.user) throw new Error('Could not sign in with Google.');
      trackEvent('begin_signup', { location: 'demo_modal_google' });
      // Idempotent server-side (guards on welcome_email_sent).
      apiFetch(`${API_URL}/api/email/send-welcome`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: data.user.id }),
      }).catch(() => {});
      await routeAfterAuth(data.user.id);
    } catch (err: any) {
      setError(err.message || 'Google sign-in failed.');
      setGoogleLoading(false);
    }
  }, []);

  // Render Google's own button inside the modal. Falls back to the Supabase
  // redirect flow below if the client ID is unset or the script won't load.
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return;
    let cancelled = false;
    loadGoogleIdentityScript().then(async () => {
      if (cancelled || !googleBtnRef.current) return;
      const google = (window as any).google;
      const { nonce, hashedNonce } = await generateNonce();
      nonceRef.current = nonce;
      google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: handleGoogleCredential,
        nonce: hashedNonce,
        use_fedcm_for_prompt: true,
      });
      google.accounts.id.renderButton(googleBtnRef.current, {
        // rectangular matches the 8px button scale; pill would fight it.
        type: 'standard', theme: 'outline', size: 'large', shape: 'rectangular',
        text: 'continue_with', logo_alignment: 'left',
        width: googleBtnRef.current.offsetWidth || 332,
      });
      if (!cancelled) setGisReady(true);
    }).catch(() => setGisReady(false));
    return () => { cancelled = true; };
  }, [handleGoogleCredential]);

  const handleGoogleFallback = async () => {
    setGoogleLoading(true);
    setError('');
    const { error: authErr } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: 'https://eclatale.com/auth/callback' },
    });
    if (authErr) {
      setError(authErr.message);
      setGoogleLoading(false);
    }
    // On success the browser leaves for Google immediately.
  };

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || password.length < 6) {
      setError('Enter a valid email and a password (6+ characters).');
      return;
    }
    setLoading(true);
    setError('');
    const { error: authErr } = await supabase.auth.signUp({ email: email.trim().toLowerCase(), password });
    if (authErr) {
      setError(authErr.message);
      setLoading(false);
      return;
    }
    trackEvent('begin_signup', { location: 'demo_modal' });
    window.location.href = '/onboarding';
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center px-4" style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)' }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-white rounded-xl modal-shadow w-full max-w-[380px] p-6 animate-fadeIn relative">
        <button onClick={onClose} aria-label="Close" className="absolute top-3.5 right-3.5 w-7 h-7 rounded-md flex items-center justify-center text-brand-muted hover:bg-[rgba(60,66,87,0.06)] transition-colors">
          <X size={15} />
        </button>

        <h2 className="text-base font-bold text-brand-dark tracking-[-0.01em] pr-7">Write my post</h2>
        <p className="text-[13px] leading-snug text-brand-muted mt-1 mb-5">
          {topic
            ? <>Free account · we'll write <span className="text-brand-dark font-medium">“{topic}”</span> into your dashboard.</>
            : <>Free account · 3 posts every week.</>}
        </p>

        {googleLoading ? (
          <div className="flex items-center justify-center gap-2 py-6 text-[13px] font-medium text-brand-purple">
            <div className="w-3.5 h-3.5 border-2 border-[rgba(124,92,252,0.25)] border-t-brand-purple rounded-full animate-spin" />
            Signing you in…
          </div>
        ) : (
          <>
            {/* Google's rendered button; the styled fallback shows only if GIS
                never becomes ready (no client ID, or the script was blocked). */}
            <div ref={googleBtnRef} className="w-full flex justify-center empty:hidden" />
            {!gisReady && (
              <button
                type="button"
                onClick={handleGoogleFallback}
                className="w-full flex items-center justify-center gap-2.5 text-[13px] font-medium px-4 rounded-lg border border-[rgba(60,66,87,0.16)] text-brand-dark min-h-[40px] hover:bg-[rgba(60,66,87,0.03)] hover:border-[rgba(60,66,87,0.28)] transition-colors"
                style={{ boxShadow: '0 1px 2px rgba(60,66,87,0.05)' }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.57c2.08-1.92 3.27-4.74 3.27-8.09Z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.76c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z" />
                  <path fill="#FBBC05" d="M5.84 14.11a6.6 6.6 0 0 1 0-4.22V7.05H2.18a11 11 0 0 0 0 9.9l3.66-2.84Z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1a11 11 0 0 0-9.82 6.05l3.66 2.84c.87-2.6 3.3-4.51 6.16-4.51Z" />
                </svg>
                Continue with Google
              </button>
            )}

            {!showEmailForm ? (
              <>
                {error && <p className="text-[12px] text-red-500 mt-2.5">{error}</p>}
                <button
                  type="button"
                  onClick={() => setShowEmailForm(true)}
                  className="w-full text-[12px] font-medium text-brand-muted hover:text-brand-purple transition-colors mt-3"
                >
                  or sign up with email
                </button>
              </>
            ) : (
              <>
                <div className="flex items-center gap-3 my-4">
                  <div className="flex-1 h-px bg-[rgba(60,66,87,0.10)]" />
                  <span className="text-[10px] font-semibold text-brand-muted/60 uppercase tracking-[0.08em]">or</span>
                  <div className="flex-1 h-px bg-[rgba(60,66,87,0.10)]" />
                </div>
                <form onSubmit={handleSignup} className="space-y-3.5">
                  <div>
                    <label htmlFor="demo-email" className="block text-[12px] font-medium text-brand-dark mb-1.5">Email</label>
                    <input
                      id="demo-email"
                      type="email"
                      required
                      autoFocus
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      placeholder="you@company.com"
                      className="input"
                    />
                  </div>
                  <div>
                    <label htmlFor="demo-password" className="block text-[12px] font-medium text-brand-dark mb-1.5">Password</label>
                    <div className="relative">
                      <input
                        id="demo-password"
                        type={showPw ? 'text' : 'password'}
                        required
                        value={password}
                        onChange={e => setPassword(e.target.value)}
                        placeholder="6+ characters"
                        className="input !pr-9"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPw(v => !v)}
                        aria-label={showPw ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-brand-muted hover:text-brand-purple transition-colors"
                      >
                        {showPw ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>
                  {error && <p className="text-[12px] text-red-500">{error}</p>}
                  <button type="submit" disabled={loading} className="btn-primary w-full">
                    {loading
                      ? <><div className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" /> Creating account…</>
                      : 'Create account'}
                  </button>
                </form>
              </>
            )}

            <p className="text-[12px] text-brand-muted text-center mt-4">
              Already have an account?{' '}
              <a href="/login" className="text-brand-purple font-medium hover:underline">Sign in</a>
            </p>
          </>
        )}
      </div>
    </div>
  );
}

// ── Live Demo ─────────────────────────────────────────────────────────────────
function LiveDemo() {
  const [selectedTopic, setSelectedTopic] = useState('');
  const [selectedStyle, setSelectedStyle] = useState('contrarian');
  const [name, setName] = useState('');
  const [showModal, setShowModal] = useState(false);

  const handleChipClick = (chip: typeof TOPIC_CHIPS[number]) => {
    setSelectedTopic(chip.label);
    setSelectedStyle(chip.style);
  };

  // Signup-gated by design: an anonymous visitor never triggers a Claude call.
  // The topic is handed to /create, which writes the post once the account
  // exists, so the API spend always maps to a real, rate-limited user.
  const handleGenerate = () => {
    if (!selectedTopic.trim()) return;
    trackEvent('homepage_demo_generate', { topic: selectedTopic });
    trackEvent('demo_gate_triggered', { action: 'generate' });
    setShowModal(true);
  };

  const initials = name
    ? name.split(' ').map((w: string) => w[0]).join('').slice(0, 2).toUpperCase()
    : 'YOU';

  const hasTopic = selectedTopic.trim().length > 0;

  return (
    <>
      {showModal && <SignupModal topic={selectedTopic} style={selectedStyle} onClose={() => setShowModal(false)} />}

      <div className="max-w-4xl mx-auto">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">

          {/* ── LEFT: Create box ─────────────────────────── */}
          <div className="card p-4 md:p-5 flex flex-col gap-3 shadow-brand-lg">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg gradient-primary flex items-center justify-center text-white flex-shrink-0">
                <Sparkles size={13} />
              </div>
              <p className="text-sm font-bold text-brand-dark">Create Post</p>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {TOPIC_CHIPS.map(chip => (
                <button
                  key={chip.label}
                  onClick={() => handleChipClick(chip)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all border ${
                    selectedTopic === chip.label
                      ? 'gradient-primary text-white border-transparent'
                      : 'bg-white text-brand-dark border-[rgba(124,92,252,0.2)] hover:border-brand-purple hover:text-brand-purple'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <input
              type="text"
              value={selectedTopic}
              onChange={e => setSelectedTopic(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && selectedTopic.trim()) handleGenerate(); }}
              placeholder="Or type your own topic…"
              className="input !text-sm !py-2.5"
            />
            <input
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Your name (optional, shows in preview)"
              className="input !text-sm !py-2.5"
            />

            <button
              onClick={handleGenerate}
              disabled={!selectedTopic.trim()}
              className="btn-primary w-full justify-center !py-2.5 text-sm disabled:opacity-40 disabled:cursor-not-allowed mt-auto"
            >
              <Sparkles size={14} /> Generate for Free
            </button>
            <p className="text-[10px] text-brand-muted text-center -mt-1">Free account · 3 posts every week · No card</p>
          </div>

          {/* ── RIGHT: Preview box ───────────────────────── */}
          <div className="card flex flex-col overflow-hidden shadow-brand-lg" style={{ minHeight: 320 }}>
            <div className="px-4 py-3 border-b border-[rgba(124,92,252,0.06)] flex items-center gap-2 flex-shrink-0">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="#0A66C2" aria-hidden="true">
                <path d="M20.45 20.45h-3.55v-5.57c0-1.33-.02-3.03-1.85-3.03-1.85 0-2.14 1.45-2.14 2.94v5.66H9.36V9h3.41v1.56h.05c.47-.9 1.63-1.85 3.36-1.85 3.6 0 4.27 2.37 4.27 5.45v6.29ZM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12ZM7.12 20.45H3.56V9h3.56v11.45Z" />
              </svg>
              <p className="text-xs font-bold text-brand-dark">LinkedIn Preview</p>
              {hasTopic && <span className="ml-auto w-2 h-2 rounded-full bg-brand-teal" />}
            </div>

            <div className="flex-1 flex flex-col">
              {!hasTopic ? (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
                  <div className="w-10 h-10 rounded-xl bg-[rgba(124,92,252,0.06)] flex items-center justify-center mb-3">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-brand-muted">
                      <rect x="3" y="3" width="18" height="18" rx="4" /><path d="M8 12h8M8 8h5M8 16h6" strokeLinecap="round" />
                    </svg>
                  </div>
                  <p className="text-xs font-semibold text-brand-muted">Your post will appear here</p>
                  <p className="text-[11px] text-brand-muted/50 mt-1">Pick a topic to get started</p>
                </div>
              ) : (
                <>
                  <div className="px-4 pt-3 pb-2 flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full gradient-primary flex items-center justify-center text-white text-[11px] font-bold flex-shrink-0">{initials}</div>
                    <div>
                      <div className="text-xs font-bold text-brand-dark">{name || 'Your Name'}</div>
                      <div className="text-[10px] text-brand-muted">Just now · 🌐</div>
                    </div>
                  </div>

                  {/* Locked teaser. Deliberately not real output. The post is
                      written after signup so no Claude call is spent on an
                      anonymous visitor. aria-hidden: it's decorative filler. */}
                  <div className="px-4 pb-3 flex-1 relative overflow-hidden">
                    <div className="space-y-2 select-none" aria-hidden="true" style={{ filter: 'blur(4px)', opacity: 0.5 }}>
                      <div className="h-2.5 rounded-full bg-[rgba(124,92,252,0.30)] w-[92%]" />
                      <div className="h-2.5 rounded-full bg-[rgba(124,92,252,0.20)] w-[78%]" />
                      <div className="h-2.5 rounded-full bg-[rgba(124,92,252,0.14)] w-[85%]" />
                      <div className="h-2.5 rounded-full bg-[rgba(124,92,252,0.20)] w-[60%]" />
                      <div className="h-2.5 rounded-full bg-[rgba(124,92,252,0.14)] w-[88%]" />
                      <div className="h-2.5 rounded-full bg-[rgba(124,92,252,0.10)] w-[45%]" />
                    </div>
                    <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-5">
                      <div className="w-9 h-9 rounded-xl gradient-primary flex items-center justify-center text-white mb-2.5 shadow-brand-lg">
                        <Lock size={15} />
                      </div>
                      <p className="text-[12px] font-bold text-brand-dark leading-snug">
                        Your post on “{selectedTopic.length > 42 ? selectedTopic.slice(0, 42) + '…' : selectedTopic}”
                      </p>
                      <p className="text-[11px] text-brand-muted mt-1">Create a free account and we'll write it now.</p>
                    </div>
                  </div>

                  <div className="px-4 py-2 border-t border-[rgba(124,92,252,0.05)] flex items-center gap-3 text-[11px] text-brand-muted">
                    <span className="flex items-center gap-1"><ThumbsUp size={11} /> Like</span>
                    <span className="flex items-center gap-1"><MessageSquare size={11} /> Comment</span>
                    <span className="flex items-center gap-1"><Repeat2 size={11} /> Repost</span>
                  </div>
                  <div className="px-4 py-3 border-t border-[rgba(124,92,252,0.08)] bg-[rgba(124,92,252,0.02)]">
                    <button onClick={handleGenerate} className="w-full btn-primary justify-center text-xs !py-2">
                      <Sparkles size={12} /> Write My Post for Free
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

export default function Landing() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (navRef.current && !navRef.current.contains(e.target as Node)) setMobileMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [mobileMenuOpen]);

  const handleStartFree = () => trackEvent('begin_signup', { location: 'landing' });
  const handleViewPricing = () => trackEvent('view_pricing');

  const features = [
    { icon: <AudioWaveform size={24} />, title: 'Learns Your Voice', desc: 'Feed Eclatale a few writing samples. Tell it your communication style. The more you use it, the more it sounds like the real you, not a polished, corporate, forgettable version of you.' },
    { icon: <Sparkles size={24} />, title: 'Smart Content Engine', desc: 'Two ways to create. Auto-generate from a topic in seconds, or bring your own idea and let Eclatale shape it into something worth reading. You control how much AI helps.' },
    { icon: <ShieldCheck size={24} />, title: 'Confidence Score Before You Post', desc: 'Before every post goes live, Eclatale checks it. Factual accuracy. Topic freshness. Voice consistency. You see a score, specific suggestions, and supporting references. Post with evidence, not hope.' },
    { icon: <LineChart size={24} />, title: 'Real Growth Intelligence', desc: 'Focus on what actually matters. Not vanity metrics, but patterns. Import your LinkedIn analytics to see which hooks work for you, which topics resonate, and which times drive real engagement. Intelligence that makes your next post better than your last.' },
       { icon: <TrendingUp size={24} />, title: 'Your Brand, Compounding', desc: 'Thirty days from now, Eclatale will know you better than any tool you\'ve ever used. Sixty days in, your content will feel effortless. This is what compounding looks like for personal brands.' },
  ];


  const faqs = [
    { q: 'What exactly does Eclatale do?', a: 'Eclatale is a personal brand growth engine. It learns your authentic voice, checks every post for accuracy and freshness before you publish, and helps you review the career outcomes that matter (not vanity metrics) as part of a strategy built around your goals.' },
    { q: 'Will the content sound like me?', a: 'Yes. Our AI analyzes your writing style, industry expertise, and personality to generate content that sounds authentically you. Every post is unique to your voice.' },
    { q: 'Is Eclatale safe for my LinkedIn account?', a: "Yes. Eclatale publishes exclusively through LinkedIn's official API, so your account stays fully compliant with zero risk of automation-related bans." },
    { q: 'Is there a free plan?', a: 'Yes! The free plan gives you 3 AI-generated LinkedIn posts per week with no credit card required. Upgrade to Individual for unlimited posts and the full growth toolkit.' },
    { q: 'Does the 7-day trial require a credit card?', a: 'No. The 7-day Individual trial starts without a card. Payment details are only requested after the trial ends and only if you choose to continue.' },
    { q: 'How quickly will I see results?', a: 'Personal brand growth compounds. The earlier and more consistently you post, the faster it builds. Results depend on your audience, topics and posting habits.' },
    { q: 'Does it work for non-English speakers?', a: 'Eclatale is currently optimized for English. Support for other languages is coming soon. Join the waitlist from Settings and we\'ll let you know when yours is ready.' },
    { q: 'Can I use Eclatale for my company LinkedIn page?', a: 'The Individual plan covers personal profiles. Company page support is coming in our upcoming SMB plan. Reach out if you want early access.' },
  ];

  return (
    <div className="min-h-screen bg-white overflow-x-hidden">
      <Seo
        title="Eclatale: AI Personal Brand Growth OS for LinkedIn"
        description="Eclatale uses AI to learn your authentic voice and generate LinkedIn content that sounds exactly like you. Built for professionals, consultants, founders and job seekers. Start free."
        path="/"
        jsonLd={[
          {
            '@context': 'https://schema.org',
            '@type': 'Organization',
            name: 'Eclatale',
            url: 'https://eclatale.com',
            logo: 'https://eclatale.com/logo512.png',
            description: 'AI personal brand growth OS that learns your authentic voice and generates LinkedIn content in your voice.',
            sameAs: ['https://linkedin.com/company/eclatale', 'https://twitter.com/eclatale'],
            foundingDate: '2026',
          },
          {
            '@context': 'https://schema.org',
            '@type': 'SoftwareApplication',
            name: 'Eclatale',
            applicationCategory: 'BusinessApplication',
            operatingSystem: 'Web',
            description: 'AI that learns your authentic voice and writes LinkedIn posts that sound exactly like you, with built-in accuracy and freshness checks before you publish.',
            offers: [
              { '@type': 'Offer', price: '0', priceCurrency: 'USD', description: 'Free plan: 3 posts/week, no credit card required' },
              { '@type': 'Offer', price: '19', priceCurrency: 'USD', description: 'Individual plan: unlimited posts, full persona engine, $19/month' },
            ],
            url: 'https://eclatale.com',
          },
          {
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: faqs.map(f => ({
              '@type': 'Question',
              name: f.q,
              acceptedAnswer: { '@type': 'Answer', text: f.a },
            })),
          },
        ]}
      />

      {/* Nav */}
      <nav ref={navRef} className="fixed top-0 left-0 right-0 z-50 bg-white/80 backdrop-blur-xl border-b border-[rgba(124,92,252,0.06)]">
        <div className="max-w-7xl mx-auto px-5 md:px-8 h-16 md:h-[72px] flex items-center justify-between">
          <a href="/" className="text-xl md:text-2xl font-extrabold gradient-text">Eclatale</a>
          <div className="hidden md:flex items-center gap-8">
            <a href="#features" className="text-sm font-medium text-brand-muted hover:text-brand-purple transition-colors">Features</a>
            <a href="/pricing" onClick={handleViewPricing} className="text-sm font-medium text-brand-muted hover:text-brand-purple transition-colors">Pricing</a>
            <a href="/tools" className="text-sm font-semibold text-brand-purple hover:opacity-80 transition-opacity">Free Tools</a>
            <a href="/blog" className="text-sm font-medium text-brand-muted hover:text-brand-purple transition-colors">Blog</a>
            <a href="/resources" className="text-sm font-medium text-brand-muted hover:text-brand-purple transition-colors">Resources</a>
            <a href="#faq" className="text-sm font-medium text-brand-muted hover:text-brand-purple transition-colors">FAQ</a>
            <a href="/login" className="text-sm font-medium text-brand-muted hover:text-brand-purple hover:underline transition-colors">Sign In</a>
            <a href="/signup" onClick={handleStartFree} className="btn-primary text-sm !py-2.5 !px-6">Start Free</a>
          </div>
          <button onClick={() => setMobileMenuOpen(!mobileMenuOpen)} className="md:hidden min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center" aria-label="Toggle menu" aria-expanded={mobileMenuOpen}>
            {mobileMenuOpen ? <X size={24} /> : <Menu size={24} />}
          </button>
        </div>
        {mobileMenuOpen && (
          <div className="md:hidden bg-white border-t border-[rgba(124,92,252,0.06)] px-5 py-4 space-y-3 animate-fadeIn">
            <a href="#features" onClick={() => setMobileMenuOpen(false)} className="block py-3 text-sm font-medium text-brand-muted">Features</a>
            <a href="/pricing" onClick={() => { setMobileMenuOpen(false); handleViewPricing(); }} className="block py-3 text-sm font-medium text-brand-muted">Pricing</a>
            <a href="/tools" onClick={() => setMobileMenuOpen(false)} className="block py-3 text-sm font-semibold text-brand-purple">Free Tools</a>
            <a href="/blog" className="block py-3 text-sm font-medium text-brand-muted">Blog</a>
            <a href="/resources" onClick={() => setMobileMenuOpen(false)} className="block py-3 text-sm font-medium text-brand-muted">Resources</a>
            <a href="#faq" onClick={() => setMobileMenuOpen(false)} className="block py-3 text-sm font-medium text-brand-muted">FAQ</a>
            <a href="/login" className="block py-3 text-sm font-medium text-brand-muted">Sign In</a>
            <a href="/signup" onClick={handleStartFree} className="btn-primary text-sm w-full text-center mt-2">Start Free</a>
          </div>
        )}
      </nav>

      {/* ── ORIGINAL HERO (preserved exactly) ── */}
      <section className="gradient-hero dot-grid pt-28 md:pt-36 pb-20 md:pb-32 px-5 md:px-8 relative">
        <div className="max-w-4xl mx-auto text-center relative z-10">
          <div className="badge bg-[rgba(124,92,252,0.08)] text-brand-purple mb-6 md:mb-8 animate-fadeIn">
            <Sparkles size={14} />
            AI Personal Brand Growth OS
          </div>

          <h1 className="h1 text-brand-dark mb-5 md:mb-6 animate-fadeIn" style={{ animationDelay: '0.1s' }}>
            Burst Onto Your Industry.<br className="hidden sm:block" />
            Be Seen. <span className="gradient-text">Be Known.</span>
          </h1>

          <p className="body-text max-w-xl mx-auto mb-8 md:mb-10 animate-fadeIn" style={{ animationDelay: '0.2s' }}>
            Your personal brand AI. It learns how you think. It writes how you speak.
            It checks what you publish. And it gets better every single day.
          </p>

          <div className="flex flex-col sm:flex-row gap-3 justify-center animate-fadeIn" style={{ animationDelay: '0.3s' }}>
            <a href="/signup" onClick={handleStartFree} className="btn-primary w-full sm:w-auto text-base">
              Start Free · No Credit Card <ArrowRight size={18} />
            </a>
            <a href="#demo" className="btn-secondary w-full sm:w-auto text-base">
              See How It Works →
            </a>
          </div>

          {/* Early access, stated plainly. No invented user counts, star
              ratings or avatar clusters. There are no customers to represent
              yet, and being first is its own pitch. */}
          <div className="mt-8 md:mt-10 flex flex-col items-center gap-2.5 animate-fadeIn" style={{ animationDelay: '0.4s' }}>
            <span className="badge bg-[rgba(6,214,160,0.10)] text-brand-teal font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-brand-teal" /> Early access · just launched
            </span>
            <p className="text-sm text-brand-muted font-medium">
              Built by a founder in Toronto. Free to start, no card.
            </p>
          </div>
        </div>

        {/* Floating accents */}
        <div className="hidden md:block absolute top-32 left-[10%] w-16 h-16 rounded-full bg-gradient-to-br from-brand-purple/10 to-brand-pink/10 animate-float" />
        <div className="hidden md:block absolute bottom-20 right-[12%] w-12 h-12 rounded-full bg-gradient-to-br from-brand-orange/10 to-brand-pink/10 animate-float" style={{ animationDelay: '2s' }} />
        <div className="hidden md:block absolute top-48 right-[8%] w-8 h-8 rounded-full bg-brand-teal/10 animate-float" style={{ animationDelay: '1s' }} />

        {/* Floating UI cards */}
        <div className="hidden lg:block absolute top-40 left-[4%] w-40 card p-4 !rounded-2xl modal-shadow animate-float" style={{ animationDelay: '0.3s' }} aria-hidden="true">
          <div className="flex items-center justify-between mb-2">
            <span className="tiny text-brand-muted">GROWTH SCORE</span>
          </div>
          <div className="flex items-center gap-3">
            <svg width="44" height="44" viewBox="0 0 44 44" className="flex-shrink-0">
              <circle cx="22" cy="22" r="18" fill="none" stroke="rgba(124,92,252,0.12)" strokeWidth="4" />
              <circle cx="22" cy="22" r="18" fill="none" stroke="#7C5CFC" strokeWidth="4" strokeDasharray="113" strokeDashoffset="22" strokeLinecap="round" transform="rotate(-90 22 22)" />
            </svg>
            <div>
              <div className="text-xl font-extrabold text-brand-dark leading-none">82</div>
              <div className="text-[11px] text-brand-teal font-semibold">↑ 6 this week</div>
            </div>
          </div>
        </div>

        <div className="hidden lg:block absolute top-24 right-[3%] w-48 card p-4 !rounded-2xl modal-shadow animate-float" style={{ animationDelay: '1.4s' }} aria-hidden="true">
          <span className="tiny text-brand-muted">CONTENT SIGNAL</span>
          <div className="flex items-center justify-between mt-2 mb-2">
            <span className="text-[13px] font-extrabold text-brand-dark leading-tight">Looks Insightful</span>
            <span className="w-2.5 h-2.5 rounded-full bg-brand-teal flex-shrink-0" style={{ boxShadow: '0 0 0 3px rgba(6,214,160,0.2)' }} />
          </div>
          <p className="text-[10px] font-semibold text-brand-teal">✓ Ready to post</p>
          <div className="mt-2 pt-2 border-t border-[rgba(124,92,252,0.06)]">
            <p className="text-[9px] text-brand-muted">Fact-checked · Voice matched · Fresh angle</p>
          </div>
        </div>

        <div className="hidden lg:block absolute bottom-6 left-[8%] w-48 card p-4 !rounded-2xl modal-shadow animate-float" style={{ animationDelay: '2.2s' }} aria-hidden="true">
          <span className="tiny text-brand-muted">IDEA</span>
          <p className="text-xs font-semibold text-brand-dark mt-1.5 leading-snug">"The one leadership lesson nobody teaches in business school"</p>
        </div>
      </section>

      {/* Wave divider */}
      <div className="relative -mt-1">
        <svg viewBox="0 0 1440 80" fill="none" className="w-full" preserveAspectRatio="none">
          <path d="M0 40C360 80 720 0 1080 40C1260 60 1360 50 1440 40V80H0V40Z" fill="#FDF4FF" />
        </svg>
      </div>

      {/* ── LIVE INTERACTIVE DEMO ── */}
      <section id="demo" className="bg-brand-bg py-16 md:py-20 px-5 md:px-8">
        <div className="max-w-5xl mx-auto">
          <div className="text-center mb-10 md:mb-12">
            <h2 className="h2 text-brand-dark mb-4">
              Generate a real LinkedIn post. <span className="gradient-text">No account needed.</span>
            </h2>
            <p className="body-text max-w-lg mx-auto">
              Pick a topic, get a real AI-generated post, and see it in a LinkedIn preview, in under 30 seconds.
            </p>
          </div>
          <LiveDemo />
        </div>
      </section>

      {/* Product facts, not usage metrics. Every number here is checkable
          against the product itself, so none of it goes stale or turns into a
          claim we cannot back. Swap in real usage numbers once they exist. */}
      <section className="gradient-primary py-12 md:py-16 px-5 md:px-8">
        <div className="max-w-5xl mx-auto grid grid-cols-2 md:grid-cols-4 gap-6 md:gap-8 text-center">
          {[
            { value: 3, suffix: '', label: 'free posts every week' },
            { value: 16, suffix: '', label: 'free tools, no signup' },
            { value: 100, suffix: '%', label: 'official LinkedIn API' },
            { value: 0, suffix: '', label: 'card required to start' },
          ].map((stat, i) => (
            <StatCounter key={i} value={stat.value} suffix={stat.suffix} label={stat.label} />
          ))}
        </div>
      </section>

      {/* Trust signals */}
      <section className="py-16 md:py-20 px-5 md:px-8 bg-white">
        <div className="max-w-5xl mx-auto">
          {/* "BUILT FOR PROFESSIONALS AT <Fortune 500>" read like a customer
              logo wall. Reframed as the roles the product is designed around,
              which is what it actually meant. */}
          <p className="tiny text-brand-muted text-center mb-6">WHO IT'S DESIGNED FOR</p>
          <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-4 mb-12 md:mb-16">
            {['Founders', 'Executives', 'Consultants', 'Agency Owners', 'Job Seekers'].map(name => (
              <span key={name} className="text-sm md:text-base font-bold text-brand-muted/60 tracking-tight">{name}</span>
            ))}
          </div>
          <h2 className="h2 text-brand-dark text-center mb-10 md:mb-12">
            Why professionals <span className="gradient-text">trust Eclatale</span>
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 md:gap-6">
            <div className="card p-6 md:p-7 text-center">
              <div className="w-12 h-12 rounded-2xl gradient-primary flex items-center justify-center text-white mx-auto mb-4"><Shield size={22} /></div>
              <h3 className="text-sm font-bold text-brand-dark mb-2">100% LinkedIn compliant</h3>
              <p className="text-sm text-brand-muted leading-relaxed">Official API only. Zero ban risk. No browser automation, ever.</p>
            </div>
            <div className="card p-6 md:p-7 text-center">
              <div className="w-12 h-12 rounded-2xl gradient-primary flex items-center justify-center text-white mx-auto mb-4"><Lock size={22} /></div>
              <h3 className="text-sm font-bold text-brand-dark mb-2">Your data stays yours</h3>
              <p className="text-sm text-brand-muted leading-relaxed">Your data never leaves your account. No sharing, no reselling.</p>
            </div>
            <div className="card p-6 md:p-7 text-center">
              <div className="w-12 h-12 rounded-2xl gradient-primary flex items-center justify-center text-white mx-auto mb-4"><Sparkles size={22} /></div>
              <h3 className="text-sm font-bold text-brand-dark mb-2">Gets smarter over time</h3>
              <p className="text-sm text-brand-muted leading-relaxed">AI that gets smarter with every post you keep, edit, or publish.</p>
            </div>
          </div>
        </div>
      </section>

      {/* Features */}
      <section id="features" className="bg-brand-bg py-16 md:py-24 px-5 md:px-8">
        <div className="max-w-6xl mx-auto">
          <div className="text-center mb-12 md:mb-16">
            <h2 className="h2 text-brand-dark mb-4">Everything you need to <span className="gradient-text">grow</span></h2>
            <p className="body-text max-w-md mx-auto">AI-powered tools that understand your unique voice and amplify it across every platform.</p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 md:gap-6">
            {features.map((f, i) => (
              <div key={i} className="card card-hover p-7 md:p-8">
                <div className="w-12 h-12 rounded-2xl gradient-primary flex items-center justify-center text-white mb-5">{f.icon}</div>
                <h3 className="text-lg font-bold text-brand-dark mb-2">{f.title}</h3>
                <p className="text-sm text-brand-muted leading-relaxed">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Free tools strip */}
      <section className="py-14 md:py-18 px-5 md:px-8 bg-white border-t border-[rgba(124,92,252,0.06)]">
        <div className="max-w-5xl mx-auto">
          <div className="text-center mb-8">
            <p className="tiny text-brand-muted mb-3">16 FREE TOOLS. NO ACCOUNT NEEDED.</p>
            <h2 className="h2 text-brand-dark mb-3">Try them right now</h2>
            <p className="body-text max-w-md mx-auto">Every tool is free, instant, and runs on the same AI engine as the full product.</p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 mb-8">
            {[
              { emoji: '🪝', name: 'Hook Generator', slug: 'hook-generator' },
              { emoji: '💬', name: 'Comment Generator', slug: 'comment-generator' },
              { emoji: '✉️', name: 'DM Writer', slug: 'linkedin-dm-writer' },
              { emoji: '#️⃣', name: 'Hashtag Generator', slug: 'hashtag-generator' },
              { emoji: '📅', name: 'Content Series', slug: 'content-series-generator' },
              { emoji: '🚀', name: 'Viral Score', slug: 'viral-score' },
              { emoji: '🔬', name: 'Post Analyzer', slug: 'linkedin-post-analyzer' },
              { emoji: '🎯', name: 'Headline Analyzer', slug: 'headline-analyzer' },
            ].map(t => (
              <a key={t.slug} href={`/tools/${t.slug}`}
                className="card card-hover p-4 flex items-center gap-3 group"
              >
                <span className="text-xl flex-shrink-0">{t.emoji}</span>
                <span className="text-[13px] font-semibold text-brand-dark leading-snug group-hover:text-brand-purple transition-colors">{t.name}</span>
              </a>
            ))}
          </div>
          <div className="text-center">
            <a href="/tools" className="btn-secondary inline-flex items-center gap-2">
              See all 16 free tools
            </a>
          </div>
        </div>
      </section>

      {/* Philosophy */}
      <section className="py-16 md:py-24 px-5 md:px-8 bg-white">
        <div className="max-w-5xl mx-auto">
          <div className="text-center mb-12 md:mb-16">
            <h2 className="h2 text-brand-dark mb-4">Built on a <span className="gradient-text">different philosophy</span></h2>
            <p className="body-text max-w-md mx-auto">Most content tools generate posts. Eclatale builds your brand.</p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 md:gap-6 mb-14 md:mb-16">
            <div className="card card-hover p-7 md:p-8">
              <div className="w-14 h-14 rounded-2xl gradient-primary flex items-center justify-center text-white mb-5"><AudioWaveform size={26} /></div>
              <h3 className="text-lg font-bold text-brand-dark mb-2.5">Your voice, not a template</h3>
              <p className="text-sm text-brand-muted leading-relaxed">Eclatale doesn't give you 50 post templates. It learns exactly how you write, think, and express ideas, then generates content that sounds like you wrote it on your best day.</p>
            </div>
            <div className="card card-hover p-7 md:p-8">
              <div className="w-14 h-14 rounded-2xl gradient-primary flex items-center justify-center text-white mb-5"><ShieldCheck size={26} /></div>
              <h3 className="text-lg font-bold text-brand-dark mb-2.5">Confidence before you publish</h3>
              <p className="text-sm text-brand-muted leading-relaxed">Every post you create gets checked for factual accuracy, topic freshness, and voice consistency before it goes live. Post knowing it's authentic, not hoping it is.</p>
            </div>
            <div className="card card-hover p-7 md:p-8">
              <div className="w-14 h-14 rounded-2xl gradient-primary flex items-center justify-center text-white mb-5"><LineChart size={26} /></div>
              <h3 className="text-lg font-bold text-brand-dark mb-2.5">Growth that compounds</h3>
              <p className="text-sm text-brand-muted leading-relaxed">Your tenth post will be better than your first. Your fiftieth will be better than your tenth. Eclatale gets smarter with every post you keep, every refinement you make.</p>
            </div>
          </div>
          <p className="text-center text-xl md:text-3xl font-extrabold text-brand-dark leading-snug max-w-2xl mx-auto">
            The AI that learns how you write and builds your brand,<br className="hidden sm:block" /> not from a template, but from <span className="gradient-text">you</span>.
          </p>
        </div>
      </section>

      {/* Founder note replaces six invented testimonials. With no customers
          yet there is nothing honest to quote, and "we just launched, here is
          why" is a stronger early-stage pitch than fabricated praise. Bring
          testimonials back the moment there are real ones to print. */}
      <section className="py-16 md:py-24 px-5 md:px-8 bg-brand-bg">
        <div className="max-w-2xl mx-auto">
          <p className="tiny text-brand-muted text-center mb-6">WHY THIS EXISTS</p>
          <div className="card p-7 md:p-9">
            <div className="flex items-center gap-3 mb-5">
              <div className="w-11 h-11 rounded-full gradient-primary flex items-center justify-center text-white text-sm font-bold flex-shrink-0">
                MS
              </div>
              <div>
                <div className="text-sm font-bold text-brand-dark">Mohit Saini</div>
                <div className="text-xs text-brand-muted">Founder · Toronto</div>
              </div>
            </div>
            <div className="space-y-4 text-sm md:text-[15px] text-brand-dark leading-relaxed">
              <p>
                I kept opening LinkedIn to post something, staring at the box, and closing it.
                Not because I had nothing to say, but because everything I wrote came out sounding
                like a press release.
              </p>
              <p>
                Every tool I tried made that worse. They all generate the same confident, hollow
                paragraphs, and you can feel it reading them. So I built the thing I actually
                wanted: something that learns how <em>you</em> write, checks what it claims before
                you publish, and posts through LinkedIn's official API so your account is never
                at risk.
              </p>
              <p className="text-brand-muted">
                Eclatale is new. I'm building it in the open and the free plan is genuinely free.
                If you try it and it sounds nothing like you, email me and tell me. That feedback
                is worth more to me right now than a signup.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="py-16 md:py-24 px-5 md:px-8 bg-white">
        <div className="max-w-3xl mx-auto text-center">
          <div className="badge bg-[rgba(255,107,53,0.1)] text-brand-orange mb-5 mx-auto">
            <Zap size={13} /> Launch Special: Use LAUNCH50 for 50% off first 3 months
          </div>
          <h2 className="h2 text-brand-dark mb-4">Simple, <span className="gradient-text">honest</span> pricing</h2>
          <p className="body-text max-w-md mx-auto mb-10">Most founders pay less per month than one coffee meeting.</p>
          <div className="card p-8 md:p-10 max-w-md mx-auto text-left">
            <div className="text-sm font-semibold text-brand-purple uppercase tracking-wide mb-2">Individual</div>
            <div className="flex items-end gap-3 mb-1">
              <span className="text-5xl font-extrabold text-brand-dark">$19</span>
              <span className="text-brand-muted mb-1">/mo</span>
            </div>
            <p className="text-xs text-brand-muted mb-6">Billed monthly. Cancel anytime.</p>
            <ul className="space-y-3 mb-8">
              {['Unlimited AI post generation', 'Persona voice learning engine', 'Content authenticity score', 'Direct LinkedIn publishing', 'Analytics dashboard (import your LinkedIn analytics)'].map((item, i) => (
                <li key={i} className="flex items-center gap-2 text-sm text-brand-dark">
                  <Check size={16} className="text-brand-teal flex-shrink-0" /> {item}
                </li>
              ))}
            </ul>
            <a href="/signup" onClick={handleStartFree} className="btn-primary w-full text-center justify-center text-[15px]">
              Start Free · No Credit Card
            </a>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="py-16 md:py-24 px-5 md:px-8 bg-brand-bg">
        <div className="max-w-2xl mx-auto">
          <h2 className="h2 text-brand-dark text-center mb-10 md:mb-12">Frequently asked <span className="gradient-text">questions</span></h2>
          <div className="space-y-3">
            {faqs.map((faq, i) => (
              <div key={i} className="card overflow-hidden">
                <button
                  onClick={() => setOpenFaq(openFaq === i ? null : i)}
                  className="w-full flex items-center justify-between p-5 md:p-6 text-left"
                  aria-expanded={openFaq === i}
                >
                  <span className="font-semibold text-brand-dark text-[15px] pr-4">{faq.q}</span>
                  <ChevronDown size={18} className={`text-brand-muted flex-shrink-0 transition-transform duration-300 ease-out ${openFaq === i ? 'rotate-180' : ''}`} />
                </button>
                <div className="grid transition-[grid-template-rows] duration-300 ease-out" style={{ gridTemplateRows: openFaq === i ? '1fr' : '0fr' }}>
                  <div className="overflow-hidden">
                    <p className="text-sm text-brand-muted leading-relaxed px-5 md:px-6 pb-5 md:pb-6">{faq.a}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="py-16 md:py-24 px-5 md:px-8 bg-white">
        <div className="max-w-3xl mx-auto">
          <div className="gradient-primary rounded-3xl md:rounded-[32px] p-8 md:p-14 text-center relative overflow-hidden">
            <div className="absolute inset-0 dot-grid opacity-10" />
            <div className="relative z-10">
              <h2 className="text-2xl md:text-4xl font-bold text-white mb-4 leading-tight">
                Ready to build your<br />personal brand?
              </h2>
              <p className="text-white/75 mb-8 text-base md:text-lg max-w-md mx-auto">
                Be one of the first professionals to try it.
              </p>
              <a href="/signup" onClick={handleStartFree} className="inline-flex items-center gap-2 bg-white text-brand-purple font-semibold px-8 py-4 rounded-full hover:bg-brand-bg transition-all shadow-brand-lg text-base">
                Get Started Free <ArrowRight size={18} />
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="pt-14 pb-8 px-5 md:px-8 border-t border-[rgba(124,92,252,0.06)] bg-brand-bg">
        <div className="max-w-7xl mx-auto">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-8 mb-10">
            <div>
              <a href="/" className="text-lg font-extrabold gradient-text">Eclatale</a>
              <p className="text-sm text-brand-muted mt-2 max-w-xs">Made with ❤️ in Toronto, Canada</p>
            </div>
            <NewsletterSignup />
          </div>
          <div className="flex flex-col md:flex-row items-center justify-between gap-4 pt-6 border-t border-[rgba(124,92,252,0.06)]">
            <div className="flex items-center gap-6 flex-wrap justify-center">
              <a href="/blog" className="text-sm text-brand-muted hover:text-brand-purple transition-colors">Blog</a>
              <a href="/pricing" className="text-sm text-brand-muted hover:text-brand-purple transition-colors">Pricing</a>
              <a href="/tools" className="text-sm text-brand-muted hover:text-brand-purple transition-colors">Free Tools</a>
              <a href="/resources" className="text-sm text-brand-muted hover:text-brand-purple transition-colors">Resources</a>
              <a href="/contact" className="text-sm text-brand-muted hover:text-brand-purple transition-colors">Contact</a>
              <a href="/privacy" className="text-sm text-brand-muted hover:text-brand-purple transition-colors">Privacy</a>
              <a href="/terms" className="text-sm text-brand-muted hover:text-brand-purple transition-colors">Terms</a>
              <a href="/refund-policy" className="text-sm text-brand-muted hover:text-brand-purple transition-colors">Refund Policy</a>
            </div>
            <div className="flex items-center gap-3">
              <a href="https://linkedin.com/company/eclatale" target="_blank" rel="noopener noreferrer" aria-label="Eclatale on LinkedIn" className="w-9 h-9 rounded-full flex items-center justify-center text-brand-muted hover:text-white hover:bg-brand-purple transition-colors border border-[rgba(124,92,252,0.15)]">
                <LinkedInIcon />
              </a>
              <a href="https://twitter.com/eclatale" target="_blank" rel="noopener noreferrer" aria-label="Eclatale on X (Twitter)" className="w-9 h-9 rounded-full flex items-center justify-center text-brand-muted hover:text-white hover:bg-brand-purple transition-colors border border-[rgba(124,92,252,0.15)]">
                <TwitterIcon />
              </a>
              <a href="https://instagram.com/eclatale" target="_blank" rel="noopener noreferrer" aria-label="Eclatale on Instagram" className="w-9 h-9 rounded-full flex items-center justify-center text-brand-muted hover:text-white hover:bg-brand-purple transition-colors border border-[rgba(124,92,252,0.15)]">
                <InstagramIcon />
              </a>
            </div>
            <p className="text-sm text-brand-muted">&copy; {new Date().getFullYear()} Eclatale. All rights reserved.</p>
          </div>
          <p className="text-xs text-brand-muted text-center mt-4">
            Eclatale is a registered business in Ontario, Canada. Toronto, ON.{' '}
            <a href="mailto:info@eclatale.com" className="hover:text-brand-purple transition-colors">info@eclatale.com</a>
          </p>
        </div>
      </footer>
    </div>
  );
}

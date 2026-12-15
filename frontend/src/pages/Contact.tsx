import React, { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import Seo from '../components/Seo';
import SiteFooter from '../components/SiteFooter';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="py-4 border-b border-[rgba(124,92,252,0.08)] last:border-b-0 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-6">
      <dt className="text-xs font-semibold uppercase tracking-wide text-brand-muted sm:w-48 flex-shrink-0">{label}</dt>
      <dd className="text-sm text-brand-dark">{children}</dd>
    </div>
  );
}

function ContactForm() {
  const [f, setF] = useState({ name: '', email: '', subject: '', message: '', website: '' });
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [error, setError] = useState('');
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF(p => ({ ...p, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus('sending'); setError('');
    try {
      const res = await fetch(`${API_URL}/api/contact`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Something went wrong. Please email us instead.');
      setStatus('sent');
    } catch (err: any) { setError(err.message); setStatus('error'); }
  };

  if (status === 'sent') {
    return <div className="card p-6 md:p-8 mb-6" role="status"><p className="font-bold text-brand-dark mb-1">Message sent</p><p className="text-sm text-brand-muted">Thank you. A person will reply within 2 business days.</p></div>;
  }
  return (
    <form onSubmit={submit} className="card p-6 md:p-8 mb-6">
      <h2 className="text-lg font-extrabold text-brand-dark mb-4">Send us a message</h2>
      <div className="grid sm:grid-cols-2 gap-3 mb-3">
        <label className="text-sm">Name<input className="input w-full mt-1" required maxLength={120} value={f.name} onChange={set('name')} autoComplete="name" /></label>
        <label className="text-sm">Email<input className="input w-full mt-1" type="email" required maxLength={254} value={f.email} onChange={set('email')} autoComplete="email" /></label>
      </div>
      <label className="block text-sm mb-3">Subject (optional)<input className="input w-full mt-1" maxLength={200} value={f.subject} onChange={set('subject')} /></label>
      <label className="block text-sm mb-3">Message<textarea className="input w-full mt-1" rows={5} required maxLength={5000} value={f.message} onChange={set('message')} /></label>
      {/* Hidden from people. Bots tend to fill every field. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px' }}><label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} /></label></div>
      {error && <p className="text-sm text-red-600 mb-3" role="alert">{error}</p>}
      <button className="btn-primary" disabled={status === 'sending'}>{status === 'sending' ? 'Sending...' : 'Send message'}</button>
    </form>
  );
}

export default function Contact() {
  return (
    <div className="min-h-screen gradient-bg-page">
      <Seo title="Contact" description="Contact Eclatale, a registered business in Toronto, Ontario, Canada. Email info@eclatale.com. We reply within 2 business days." path="/contact" />
      <nav className="sticky top-0 z-40 bg-white/80 backdrop-blur-xl border-b border-[rgba(124,92,252,0.06)] px-5 md:px-8 h-14 md:h-[72px] flex items-center gap-3">
        <a href="/" className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center text-brand-muted hover:text-brand-purple transition-colors" aria-label="Back"><ArrowLeft size={18} /></a>
        <a href="/" className="text-lg font-extrabold gradient-text">Eclatale</a>
      </nav>

      <div className="max-w-2xl mx-auto px-5 md:px-8 py-12 md:py-16">
        <h1 className="h2 text-brand-dark mb-2">Contact <span className="gradient-text">Eclatale</span></h1>
        <p className="text-sm text-brand-muted mb-10">Questions, support, billing or partnership enquiries. Send a message or email us and a person will reply.</p>

        <ContactForm />

        <dl className="card p-6 md:p-8">
          <Row label="Business name">Eclatale</Row>
          <Row label="Registration">Registered business in Ontario, Canada</Row>
          <Row label="City">Toronto, Ontario, Canada</Row>
          <Row label="Email">
            <a href="mailto:info@eclatale.com" className="text-brand-purple font-semibold hover:underline">info@eclatale.com</a>
          </Row>
          <Row label="Response time">Within 2 business days</Row>
        </dl>
      </div>

      <SiteFooter widthClass="max-w-7xl" />
    </div>
  );
}

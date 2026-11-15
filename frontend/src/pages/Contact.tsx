import React from 'react';
import { ArrowLeft } from 'lucide-react';
import Seo from '../components/Seo';
import SiteFooter from '../components/SiteFooter';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="py-4 border-b border-[rgba(124,92,252,0.08)] last:border-b-0 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-6">
      <dt className="text-xs font-semibold uppercase tracking-wide text-brand-muted sm:w-48 flex-shrink-0">{label}</dt>
      <dd className="text-sm text-brand-dark">{children}</dd>
    </div>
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
        <p className="text-sm text-brand-muted mb-10">Questions, support, billing or partnership enquiries. Email us and a person will reply.</p>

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

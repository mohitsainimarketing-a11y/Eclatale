import React from 'react';
import { ArrowLeft } from 'lucide-react';
import Seo from '../components/Seo';
import SiteFooter from '../components/SiteFooter';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-8">
      <h2 className="text-lg font-bold text-brand-dark mb-3">{title}</h2>
      <div className="text-sm text-brand-muted leading-relaxed space-y-3">{children}</div>
    </div>
  );
}

const mailLink = (
  <a href="mailto:info@eclatale.com" className="text-brand-purple font-semibold hover:underline">info@eclatale.com</a>
);

export default function PrivacyPolicy() {
  return (
    <div className="min-h-screen gradient-bg-page">
      <Seo title="Privacy Policy" description="How Eclatale collects, uses, and protects your data. Eclatale is a registered business in Ontario, Canada." path="/privacy" />
      <nav className="sticky top-0 z-40 bg-white/80 backdrop-blur-xl border-b border-[rgba(124,92,252,0.06)] px-5 md:px-8 h-14 md:h-[72px] flex items-center gap-3">
        <a href="/" className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center text-brand-muted hover:text-brand-purple transition-colors" aria-label="Back"><ArrowLeft size={18} /></a>
        <a href="/" className="text-lg font-extrabold gradient-text">Eclatale</a>
      </nav>

      <div className="max-w-2xl mx-auto px-5 md:px-8 py-12 md:py-16">
        <h1 className="h2 text-brand-dark mb-2">Privacy <span className="gradient-text">Policy</span></h1>
        <p className="text-sm text-brand-muted mb-10">Last updated: December 20, 2026</p>

        <Section title="Who we are">
          <p>Eclatale ("we") is a business registered in Ontario, Canada, operated by its sole proprietor from Toronto, Ontario. Contact: {mailLink}.</p>
        </Section>

        <Section title="What we collect">
          <ul className="list-disc pl-5 space-y-2">
            <li>Account data: your name, email address and profile photo.</li>
            <li>Profile details you give us: role, industry, goals, bio, writing samples and brand settings.</li>
            <li>Content you create in Eclatale: drafts, published posts, resumes and ideas.</li>
            <li>LinkedIn data, only if you connect your account through LinkedIn's official sign-in: your name, profile photo, LinkedIn member ID, and permission to publish posts that you choose to publish.</li>
            <li>Usage data: pages viewed and features used, to improve the product.</li>
            <li>Feedback and activity: ratings and comments you submit about drafts, your answers to our occasional product survey, and the days you open the app, so we can improve drafts and understand how the product is used.</li>
            <li>Billing data: handled by Stripe. We never see or store full card numbers.</li>
          </ul>
        </Section>

        <Section title="How we use it">
          <p>To provide the service (writing, checking and publishing your posts), to personalise suggestions to your voice, to show your own analytics, to send emails you have opted into, and to keep the service secure. We do not sell your data and we do not use it to train AI models.</p>
        </Section>

        <Section title="LinkedIn data">
          <p>We use LinkedIn data only to show you your own profile and posts and to publish posts you approve. We never publish without your action, never access other members' data, never scrape LinkedIn, and never automate connection requests, messages or comments. You can disconnect LinkedIn at any time in Settings, and we delete your LinkedIn tokens immediately.</p>
        </Section>

        <Section title="LinkedIn post analytics">
          <ul className="list-disc pl-5 space-y-2">
            <li>Today, Eclatale does not store LinkedIn analytics. When LinkedIn API access is available, and only with your permission, Eclatale will read analytics for posts you published (impressions, reactions, comments, shares) through LinkedIn's official API.</li>
            <li>We never access other members' data or private messages.</li>
            <li>LinkedIn data is never sold and never used to train AI models.</li>
            <li>Any analytics data we store is deleted when you disconnect LinkedIn or within 30 days of a deletion request.</li>
          </ul>
        </Section>

        <Section title="Service providers">
          <p>We share data only with providers that help us run Eclatale: Supabase (database and sign-in), Vercel (hosting), Anthropic (AI text generation), Together AI (image generation), Stripe (payments) and Google (sign-in, email delivery and site analytics). Some providers process data outside Canada, including in the United States.</p>
        </Section>

        <Section title="Retention and deletion">
          <p>We keep your data while your account is active. To export your data, email {mailLink}. To delete your account, use Settings or email {mailLink}. We delete your data within 30 days, except records we must keep for tax or legal reasons.</p>
        </Section>

        <Section title="Security">
          <p>Data is encrypted in transit. Access to production data is limited to the operator. Sign-in tokens are stored encrypted.</p>
        </Section>

        <Section title="Cookies">
          <p>We use essential cookies for sign-in and analytics cookies to understand usage. You can block analytics cookies in your browser.</p>
        </Section>

        <Section title="Your rights">
          <p>You can access, correct, export or delete your personal information, and withdraw consent, by contacting {mailLink}. If you are not satisfied, you may contact the Office of the Privacy Commissioner of Canada.</p>
        </Section>

        <Section title="Children">
          <p>Eclatale is not intended for anyone under 16.</p>
        </Section>

        <Section title="Changes">
          <p>We will post changes here and email account holders about significant changes.</p>
        </Section>

        <Section title="Governing law">
          <p>This policy is governed by the laws of Ontario and the federal laws of Canada.</p>
        </Section>
      </div>

      <SiteFooter widthClass="max-w-7xl" />
    </div>
  );
}

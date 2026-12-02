import React, { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { initAnalytics, trackEvent } from './lib/analytics';
import AriaWidget from './components/AriaWidget';
import CommandPalette from './components/CommandPalette';
import { SidebarProvider } from './contexts/SidebarContext';
import { ToastProvider } from './contexts/ToastContext';

const Landing = lazy(() => import('./pages/Landing'));
const Auth = lazy(() => import('./pages/auth'));
const AuthCallback = lazy(() => import('./pages/AuthCallback'));
const Onboarding = lazy(() => import('./pages/Onboarding'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const CreatePost = lazy(() => import('./pages/CreatePost'));
const CreateTalk = lazy(() => import('./pages/CreateTalk'));
const CreateResource = lazy(() => import('./pages/CreateResource'));
const History = lazy(() => import('./pages/History'));
const Schedule = lazy(() => import('./pages/Schedule'));
const LinkedInFinish = lazy(() => import('./pages/LinkedInFinish'));
const PersonaSetup = lazy(() => import('./pages/PersonaSetup'));
const Settings = lazy(() => import('./pages/Settings'));
const CreateVisual = lazy(() => import('./pages/CreateVisual'));
const Intelligence = lazy(() => import('./pages/Intelligence'));
const Pricing = lazy(() => import('./pages/Pricing'));
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy'));
const TermsOfService = lazy(() => import('./pages/TermsOfService'));
const RefundPolicy = lazy(() => import('./pages/RefundPolicy'));
const Contact = lazy(() => import('./pages/Contact'));
const Blog = lazy(() => import('./pages/Blog'));
const BlogPost = lazy(() => import('./pages/BlogPost'));
const Unsubscribe = lazy(() => import('./pages/Unsubscribe'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const NotFound = lazy(() => import('./pages/NotFound'));
const ExtensionAuth = lazy(() => import('./pages/ExtensionAuth'));
const ToolsHub = lazy(() => import('./pages/tools/ToolsHub'));
const ToolPage = lazy(() => import('./pages/tools/ToolPage'));
const Discover = lazy(() => import('./pages/Discover'));
const Ideas = lazy(() => import('./pages/Ideas'));
const CalendarPage = lazy(() => import('./pages/Calendar'));
const BrandBrain = lazy(() => import('./pages/BrandBrain'));
const Resources = lazy(() => import('./pages/Resources'));
const Leads = lazy(() => import('./pages/Leads'));

function PageLoader() {
  return (
    <div className="min-h-screen gradient-bg-page flex items-center justify-center">
      <div className="text-center">
        <div className="w-10 h-10 rounded-full gradient-primary animate-spin mx-auto mb-4" style={{ borderTop: '3px solid transparent' }} />
        <span className="text-sm font-medium text-brand-muted">Loading...</span>
      </div>
    </div>
  );
}

function PageViewTracker() {
  const location = useLocation();
  useEffect(() => {
    trackEvent('page_view', { page_path: location.pathname });
  }, [location]);
  return null;
}

function App() {
  useEffect(() => {
    initAnalytics();

    // Supabase's password-recovery link redirects to the Site URL root with
    // #access_token=...&type=recovery in the hash (or, if the link already
    // expired/was used, #error=access_denied&error_code=otp_expired, with
    // no `type`, since Supabase omits it on the error path). Nothing on the
    // landing page consumes either, so send both straight to the
    // reset-password screen, which renders the right state for each.
    // Root is only ever the redirect target for recovery links (confirmation
    // links point at /auth/callback instead), so an error hash landing here
    // is unambiguously a recovery-link failure.
    const isRecoveryHash = window.location.hash.includes('type=recovery') || window.location.hash.includes('error=');
    if (isRecoveryHash && window.location.pathname === '/') {
      window.location.replace(`/auth/reset-password${window.location.hash}`);
    }
  }, []);

  return (
    <Router>
      <ToastProvider>
      <SidebarProvider>
      <PageViewTracker />
      <AriaWidget />
      <CommandPalette />
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/signup" element={<Auth />} />
          <Route path="/login" element={<Auth defaultIsLogin />} />
          <Route path="/auth/callback" element={<AuthCallback />} />
          <Route path="/onboarding" element={<Onboarding />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/analytics" element={<Dashboard />} />
          <Route path="/create" element={<CreatePost />} />
          <Route path="/create/talk" element={<Navigate to="/create?mode=scratch" replace />} />
          <Route path="/create/resource" element={<Navigate to="/create?mode=repurpose" replace />} />
          <Route path="/guided" element={<Navigate to="/create" replace />} />
          <Route path="/history" element={<Navigate to="/calendar" replace />} />
          <Route path="/schedule" element={<Navigate to="/calendar?tab=calendar" replace />} />
          <Route path="/calendar" element={<CalendarPage />} />
          <Route path="/linkedin/finish" element={<LinkedInFinish />} />
          <Route path="/persona-setup" element={<Navigate to="/brand-brain" replace />} />
          <Route path="/brand-brain" element={<BrandBrain />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/create-visual" element={<CreateVisual />} />
          <Route path="/intelligence" element={<Navigate to="/ideas?tab=intel" replace />} />
          <Route path="/discover" element={<Navigate to="/ideas" replace />} />
          <Route path="/ideas" element={<Ideas />} />
          <Route path="/pricing" element={<Pricing />} />
          <Route path="/privacy" element={<PrivacyPolicy />} />
          <Route path="/terms" element={<TermsOfService />} />
          <Route path="/refund-policy" element={<RefundPolicy />} />
          <Route path="/contact" element={<Contact />} />
          <Route path="/blog" element={<Blog />} />
          <Route path="/blog/:slug" element={<BlogPost />} />
          <Route path="/unsubscribe" element={<Unsubscribe />} />
          <Route path="/auth/reset-password" element={<ResetPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/extension-auth" element={<ExtensionAuth />} />
          <Route path="/resources" element={<Resources />} />
          <Route path="/tools" element={<ToolsHub />} />
          <Route path="/tools/:toolSlug" element={<ToolPage />} />
          <Route path="/leads" element={<Leads />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
      </SidebarProvider>
      </ToastProvider>
    </Router>
  );
}

export default App;

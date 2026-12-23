import React, { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { initAnalytics, trackEvent } from './lib/analytics';
import CommandPalette from './components/CommandPalette';
import { SidebarProvider } from './contexts/SidebarContext';
import { ToastProvider } from './contexts/ToastContext';
import { lazyRoute } from './lib/lazyRoute';
import { trackVisit } from './lib/trafficTracker';
import { pingActivity } from './lib/activityPing';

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

// Loaded only on the pages that show it, so marketing pages never download it.
const AriaWidget = lazy(() => import('./components/AriaWidget'));
const ARIA_ROUTES = ['/dashboard', '/history', '/persona-setup', '/settings', '/create-visual', '/intelligence', '/pricing', '/onboarding'];

const Landing = lazyRoute(() => import('./pages/Landing'), <PageLoader />);
const Auth = lazyRoute(() => import('./pages/auth'), <PageLoader />);
const AuthCallback = lazyRoute(() => import('./pages/AuthCallback'), <PageLoader />);
const Onboarding = lazyRoute(() => import('./pages/Onboarding'), <PageLoader />);
const Dashboard = lazyRoute(() => import('./pages/Dashboard'), <PageLoader />);
const CreatePost = lazyRoute(() => import('./pages/CreatePost'), <PageLoader />);
const CreateTalk = lazyRoute(() => import('./pages/CreateTalk'), <PageLoader />);
const CreateResource = lazyRoute(() => import('./pages/CreateResource'), <PageLoader />);
const History = lazyRoute(() => import('./pages/History'), <PageLoader />);
const Schedule = lazyRoute(() => import('./pages/Schedule'), <PageLoader />);
const LinkedInFinish = lazyRoute(() => import('./pages/LinkedInFinish'), <PageLoader />);
const PersonaSetup = lazyRoute(() => import('./pages/PersonaSetup'), <PageLoader />);
const Settings = lazyRoute(() => import('./pages/Settings'), <PageLoader />);
const CreateVisual = lazyRoute(() => import('./pages/CreateVisual'), <PageLoader />);
const Intelligence = lazyRoute(() => import('./pages/Intelligence'), <PageLoader />);
const Pricing = lazyRoute(() => import('./pages/Pricing'), <PageLoader />);
const PrivacyPolicy = lazyRoute(() => import('./pages/PrivacyPolicy'), <PageLoader />);
const TermsOfService = lazyRoute(() => import('./pages/TermsOfService'), <PageLoader />);
const RefundPolicy = lazyRoute(() => import('./pages/RefundPolicy'), <PageLoader />);
const Contact = lazyRoute(() => import('./pages/Contact'), <PageLoader />);
const Blog = lazyRoute(() => import('./pages/Blog'), <PageLoader />);
const BlogPost = lazyRoute(() => import('./pages/BlogPost'), <PageLoader />);
const Unsubscribe = lazyRoute(() => import('./pages/Unsubscribe'), <PageLoader />);
const ResetPassword = lazyRoute(() => import('./pages/ResetPassword'), <PageLoader />);
const NotFound = lazyRoute(() => import('./pages/NotFound'), <PageLoader />);
const ToolsHub = lazyRoute(() => import('./pages/tools/ToolsHub'), <PageLoader />);
const ToolPage = lazyRoute(() => import('./pages/tools/ToolPage'), <PageLoader />);
const Discover = lazyRoute(() => import('./pages/Discover'), <PageLoader />);
const Ideas = lazyRoute(() => import('./pages/Ideas'), <PageLoader />);
const CalendarPage = lazyRoute(() => import('./pages/Calendar'), <PageLoader />);
const BrandBrain = lazyRoute(() => import('./pages/BrandBrain'), <PageLoader />);
const Resources = lazyRoute(() => import('./pages/Resources'), <PageLoader />);
const Leads = lazyRoute(() => import('./pages/Leads'), <PageLoader />);
const AdminBrief = lazyRoute(() => import('./pages/AdminBrief'), <PageLoader />);
const AdminApp = lazyRoute(() => import('./pages/admin/AdminApp'), <PageLoader />);

/**
 * Loads the code for the page at this URL before a prerendered page is
 * hydrated (see lib/lazyRoute.tsx). Covers every route react-snap prerenders.
 */
export async function preloadRoute(pathname: string): Promise<void> {
  const path = pathname.replace(/\/+$/, '') || '/';
  const exact: Record<string, { preload: () => Promise<void> }> = {
    '/': Landing, '/pricing': Pricing, '/signup': Auth, '/login': Auth, '/resources': Resources,
    '/privacy': PrivacyPolicy, '/terms': TermsOfService, '/refund-policy': RefundPolicy,
    '/contact': Contact, '/tools': ToolsHub, '/blog': Blog,
  };
  if (exact[path]) return exact[path].preload();
  if (path.startsWith('/blog/')) return BlogPost.preload();
  if (path.startsWith('/tools/')) {
    await ToolPage.preload();
    const { preloadTool } = await import('./pages/tools/ToolPage');
    return preloadTool(path.slice('/tools/'.length));
  }
}


function LazyAria() {
  const { pathname } = useLocation();
  // Mounted only after hydration, so the prerendered HTML always matches.
  const [mounted, setMounted] = React.useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (!mounted || !ARIA_ROUTES.some(r => pathname.startsWith(r))) return null;
  return <Suspense fallback={null}><AriaWidget /></Suspense>;
}

function PageViewTracker() {
  const location = useLocation();
  useEffect(() => {
    trackEvent('page_view', { page_path: location.pathname });
    trackVisit(location.pathname);
    // Counts a signed in person opening the app, once a day. Does nothing on marketing, legal and admin pages.
    pingActivity(location.pathname);
  }, [location]);
  // A tab left open overnight counts as a new day when the person comes back to it.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') pingActivity(window.location.pathname); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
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
      <LazyAria />
      <CommandPalette />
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
          <Route path="/resources" element={<Resources />} />
          <Route path="/tools" element={<ToolsHub />} />
          <Route path="/tools/:toolSlug" element={<ToolPage />} />
          <Route path="/leads" element={<Leads />} />
          <Route path="/admin/brief" element={<AdminBrief />} />
          <Route path="/admin" element={<AdminApp />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </SidebarProvider>
      </ToastProvider>
    </Router>
  );
}

export default App;

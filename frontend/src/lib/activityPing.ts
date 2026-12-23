import { getSupabase } from './getSupabase';
import { apiFetch } from './apiFetch';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();
const MARKER = 'eclatale_activity_day';

/**
 * Only the signed in product pages count as "opening the app". Marketing, legal, tools and admin pages never do,
 * so they never load the sign in library just to say hello.
 */
const APP_PATHS = ['/dashboard', '/analytics', '/create', '/calendar', '/brand-brain', '/settings', '/create-visual', '/ideas', '/leads', '/onboarding'];
export const isAppPath = (pathname: string) => APP_PATHS.some(p => pathname === p || pathname.startsWith(p + '/'));

const localDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Tells the server the signed in person opened the app today. At most one request per person per day per browser.
 * The server decides the day (in the person's own timezone) and who they are from the sign in token, so there is
 * nothing here to fake. A failure is silent and tried again on the next page change.
 */
export async function pingActivity(pathname: string): Promise<void> {
  try {
    if (typeof window === 'undefined' || !isAppPath(pathname)) return;
    const supabase = await getSupabase();
    const { data } = await supabase.auth.getSession();
    const uid = data.session?.user?.id;
    if (!uid) return;
    const marker = `${uid}:${localDate()}`;
    if (localStorage.getItem(MARKER) === marker) return;
    localStorage.setItem(MARKER, marker); // set first, so two quick page changes send one request
    const res = await apiFetch(`${API_URL}/api/activity/ping`, { method: 'POST', body: '{}' });
    if (!res.ok) localStorage.removeItem(MARKER);
  } catch {
    try { localStorage.removeItem(MARKER); } catch { /* storage can be blocked, ignore */ }
  }
}

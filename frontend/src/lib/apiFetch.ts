import { getSupabase } from './getSupabase';

/**
 * Drop-in replacement for fetch() against our own backend. Attaches the
 * current Supabase session's access token as an Authorization header so
 * the backend can verify the caller actually is the userId being sent in
 * the request body (see backend/lib/verifyAuth.ts). Falls back to a plain
 * unauthenticated request if there's no active session (e.g. logged-out
 * flows), same as before this existed.
 */
export async function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const supabase = await getSupabase();
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(url, { ...options, headers });
}

/**
 * Fire-and-forget POST that survives a page navigation. Await it before
 * redirecting: it resolves once the request is on its way (after the session
 * token is read), and keepalive lets the browser finish sending it while the
 * next page loads. A plain un-awaited apiFetch followed by
 * window.location.href never left the browser, because the redirect cut it
 * off while it was still reading the token.
 */
export async function apiBeacon(url: string, body: unknown): Promise<void> {
  try {
    const supabase = await getSupabase();
    const { data } = await supabase.auth.getSession();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (data.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
    fetch(url, { method: 'POST', headers, body: JSON.stringify(body), keepalive: true }).catch(() => {});
  } catch {
    // Never block the caller.
  }
}

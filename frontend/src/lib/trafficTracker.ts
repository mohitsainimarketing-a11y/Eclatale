const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();

let lastPath = '';
let referrerSent = false;

/**
 * Cookieless page view counting. Sends the path and, once per visit, the referring site and UTM tags.
 * No cookie, no stored id, no IP kept by us. Respects Do Not Track and Global Privacy Control,
 * and stays silent for automated browsers (including the prerender step of our own build).
 */
export function trackVisit(pathname: string): void {
  try {
    if (typeof window === 'undefined' || /^\/(admin|auth|unsubscribe)/.test(pathname)) return;
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
    if (nav.doNotTrack === '1' || (window as any).doNotTrack === '1' || nav.globalPrivacyControl || (nav as any).webdriver) return;
    if (pathname === lastPath) return;
    lastPath = pathname;
    const q = new URLSearchParams(window.location.search);
    const body: Record<string, string> = { path: pathname };
    if (!referrerSent) {
      referrerSent = true;
      if (document.referrer) body.referrer = document.referrer;
      for (const k of ['utm_source', 'utm_medium', 'utm_campaign']) { const v = q.get(k); if (v) body[k] = v; }
    }
    // text/plain keeps this a simple request, so the browser skips the extra preflight round trip.
    fetch(`${API_URL}/api/t`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
  } catch { /* analytics must never break a page */ }
}

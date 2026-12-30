import { apiFetch } from './apiFetch';
import { trackEvent } from './analytics';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();

const RETURN_KEY = 'eclatale_linkedin_return_to';
const PUBLISH_AFTER_KEY = 'eclatale_publish_after_connect';

// Only same-site paths, so a stored value can never send someone to another domain.
function safePath(path: string | null | undefined): string | null {
  if (!path || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return null;
  return path;
}

/**
 * Starts "Connect LinkedIn". When returnTo is given, the person lands back there
 * after connecting instead of on the dashboard (for example, the draft they were
 * about to publish).
 */
export async function startLinkedInConnect(returnTo?: string): Promise<void> {
  const target = safePath(returnTo);
  trackEvent('linkedin_connect_started', { from: target || 'settings' });
  try {
    if (target) localStorage.setItem(RETURN_KEY, target); else localStorage.removeItem(RETURN_KEY);
  } catch { /* storage blocked: falls back to the dashboard */ }
  const res = await apiFetch(`${API_URL}/api/auth/linkedin/callback`, {
    method: 'POST', body: JSON.stringify({ action: 'start' }),
  });
  const data = await res.json();
  if (!data.url) throw new Error(data.error || 'Could not start the LinkedIn connection.');
  window.location.href = data.url;
}

/** Where to go after a successful connection. Read once, then cleared. */
export function takeLinkedInReturnPath(): string {
  try {
    const target = safePath(localStorage.getItem(RETURN_KEY));
    localStorage.removeItem(RETURN_KEY);
    if (target) return target;
  } catch { /* ignore */ }
  return '/dashboard?linkedin=connected';
}

/** Remembers which draft should be offered for publishing once LinkedIn is connected. */
export function markPublishAfterConnect(postId: string): void {
  try { localStorage.setItem(PUBLISH_AFTER_KEY, postId); } catch { /* ignore */ }
}

/** True once, for the draft that was waiting on a LinkedIn connection. */
export function takePublishAfterConnect(postId: string | null): boolean {
  if (!postId) return false;
  try {
    if (localStorage.getItem(PUBLISH_AFTER_KEY) !== postId) return false;
    localStorage.removeItem(PUBLISH_AFTER_KEY);
    return true;
  } catch { return false; }
}

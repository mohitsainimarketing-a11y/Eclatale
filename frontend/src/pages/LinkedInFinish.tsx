import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { apiFetch } from '../lib/apiFetch';
import { takeLinkedInReturnPath } from '../lib/linkedinConnect';
import { trackEvent } from '../lib/analytics';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();

/** Last step of "Connect LinkedIn": saves the connection for the signed-in user. */
export default function LinkedInFinish() {
  const [error, setError] = useState('');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // the code can only be used once
    started.current = true;

    const params = new URLSearchParams(window.location.hash.slice(1));
    const code = params.get('code');
    const state = params.get('state');
    // Take the one-time code out of the address bar and history right away.
    window.history.replaceState(null, '', window.location.pathname);
    if (!code || !state) {
      setError('This page only works at the end of connecting LinkedIn.');
      return;
    }

    (async () => {
      try {
        const res = await apiFetch(`${API_URL}/api/auth/linkedin/callback`, {
          method: 'POST', body: JSON.stringify({ action: 'complete', code, state }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Could not connect LinkedIn.');
        trackEvent('linkedin_connected');
        window.location.replace(takeLinkedInReturnPath());
      } catch (e: any) {
        setError(e.message || 'Could not connect LinkedIn.');
      }
    })();
  }, []);

  return (
    <div className="min-h-screen gradient-bg-page flex items-center justify-center p-6">
      <div className="card !p-6 max-w-sm w-full text-center">
        {error ? (
          <>
            <p className="text-sm font-bold text-brand-dark mb-2">LinkedIn was not connected</p>
            <p className="text-sm text-brand-muted mb-4">{error}</p>
            <a href="/settings" className="btn-primary text-sm !py-2 !px-5 inline-flex">Go to Settings</a>
          </>
        ) : (
          <p className="text-sm text-brand-muted flex items-center justify-center gap-2">
            <Loader2 size={16} className="animate-spin" /> Connecting your LinkedIn account...
          </p>
        )}
      </div>
    </div>
  );
}

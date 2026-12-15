import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { apiFetch } from '../lib/apiFetch';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();
const KEY = 'dismissed_announcements';
const CACHE = 'announcements_cache';

interface Item { id: string; title: string; body: string; kind: 'info' | 'warning' | 'maintenance'; dismissible: boolean; link_url: string | null; link_label: string | null }
const STYLE: Record<string, string> = { info: 'bg-purple-50 border-purple-200 text-purple-900', warning: 'bg-amber-50 border-amber-200 text-amber-900', maintenance: 'bg-red-50 border-red-200 text-red-900' };

const dismissed = (): string[] => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };

/** Messages written in the admin. Shown as plain text, fetched at most every five minutes, quiet on any failure. */
export default function AnnouncementBanner() {
  const [items, setItems] = useState<Item[]>([]);
  const [gone, setGone] = useState<string[]>(dismissed());

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const cached = JSON.parse(sessionStorage.getItem(CACHE) || 'null');
        if (cached && Date.now() - cached.at < 300_000) { if (alive) setItems(cached.items); return; }
        const res = await apiFetch(`${API_URL}/api/announcements`);
        if (!res.ok) return;
        const { announcements } = await res.json();
        sessionStorage.setItem(CACHE, JSON.stringify({ at: Date.now(), items: announcements }));
        if (alive) setItems(announcements);
      } catch { /* a banner must never break the app */ }
    })();
    return () => { alive = false; };
  }, []);

  const shown = items.filter(i => !(i.dismissible && gone.includes(i.id)));
  if (!shown.length) return null;
  const close = (id: string) => { const next = [...gone, id].slice(-50); localStorage.setItem(KEY, JSON.stringify(next)); setGone(next); };

  return (
    <div className="px-4 pt-3 space-y-2" role="region" aria-label="Announcements">
      {shown.map(a => (
        <div key={a.id} className={`flex items-start gap-3 border rounded-xl px-4 py-3 text-sm ${STYLE[a.kind] || STYLE.info}`} role={a.kind === 'info' ? 'status' : 'alert'}>
          <div className="flex-1">
            <p className="font-bold">{a.title}</p>
            <p>{a.body}{a.link_url && <> <a href={a.link_url} className="underline font-semibold" {...(a.link_url.startsWith('https://eclatale.com') ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>{a.link_label || 'Learn more'}</a></>}</p>
          </div>
          {a.dismissible && <button onClick={() => close(a.id)} aria-label="Dismiss announcement" className="p-1 rounded hover:bg-black/5"><X size={16} /></button>}
        </div>
      ))}
    </div>
  );
}

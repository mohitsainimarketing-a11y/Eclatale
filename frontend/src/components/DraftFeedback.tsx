import React, { useEffect, useState } from 'react';
import { ThumbsUp, ThumbsDown } from 'lucide-react';
import { apiFetch } from '../lib/apiFetch';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();

export const FEEDBACK_REASONS = [
  { tag: 'not_my_voice', label: 'Not my voice' }, { tag: 'too_generic', label: 'Too generic' }, { tag: 'too_long', label: 'Too long' },
  { tag: 'too_short', label: 'Too short' }, { tag: 'wrong_facts', label: 'Wrong facts' }, { tag: 'other', label: 'Other' },
];

type Rating = 'up' | 'down';
type Phase = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Thumbs up or down on a generated draft, with an optional reason. The rating is saved the moment it is tapped, so
 * it counts even if the person never writes a reason. Tapping the other thumb changes the rating. The server checks
 * the draft belongs to the person, and takes who they are from their sign in, not from anything sent here.
 */
export default function DraftFeedback({ postId, surface, compact = false }: { postId: string | null; surface: 'editor' | 'calendar'; compact?: boolean }) {
  const [rating, setRating] = useState<Rating | null>(null);
  const [tag, setTag] = useState('');
  const [text, setText] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteSent, setNoteSent] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');

  // A different draft starts with a clean slate.
  useEffect(() => { setRating(null); setTag(''); setText(''); setNoteOpen(false); setNoteSent(false); setPhase('idle'); }, [postId]);

  if (!postId) return null;

  const send = async (r: Rating, t: string, note: string): Promise<boolean> => {
    setPhase('saving');
    try {
      const res = await apiFetch(`${API_URL}/api/feedback/draft`, {
        method: 'POST', body: JSON.stringify({ postId, rating: r, reasonTag: t || undefined, reasonText: note.trim() || undefined, surface }),
      });
      if (!res.ok) throw new Error('save failed');
      setPhase('saved');
      return true;
    } catch { setPhase('error'); return false; }
  };

  const choose = async (r: Rating) => {
    // Tapping the same thumb again does nothing, unless the last save failed. Then it is the retry the message promises.
    if (phase === 'saving' || (r === rating && phase !== 'error')) return;
    setRating(r); setTag(''); setText(''); setNoteSent(false); setNoteOpen(r === 'down');
    await send(r, '', '');
  };

  const sendNote = async () => {
    if (!rating) return;
    if (await send(rating, tag, text)) { setNoteOpen(false); setNoteSent(true); }
  };

  const status = phase === 'saving' ? 'Saving...' : phase === 'error' ? 'Could not save. Tap again to retry.' : phase === 'saved' ? (noteSent ? 'Thanks, your note is saved.' : 'Thanks, saved.') : '';
  const btn = (r: Rating) => `inline-flex items-center justify-center rounded-full border transition-colors ${compact ? 'w-8 h-8' : 'w-9 h-9'} ${rating === r
    ? (r === 'up' ? 'bg-green-50 border-green-300 text-green-700' : 'bg-red-50 border-red-300 text-red-700')
    : 'bg-white border-gray-200 text-gray-500 hover:text-brand-purple hover:border-purple-300'}`;

  return (
    <div className={compact ? 'px-4 py-2' : 'px-4 py-3'} data-testid="draft-feedback">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Rate this draft">
        <span className="text-[12px] font-semibold text-brand-muted">Was this draft useful?</span>
        <button type="button" className={btn('up')} aria-pressed={rating === 'up'} aria-label="Thumbs up, this draft was useful" onClick={() => choose('up')}><ThumbsUp size={15} /></button>
        <button type="button" className={btn('down')} aria-pressed={rating === 'down'} aria-label="Thumbs down, this draft was not useful" onClick={() => choose('down')}><ThumbsDown size={15} /></button>
        <span className={`text-[12px] ${phase === 'error' ? 'text-red-600' : 'text-brand-muted'}`} role="status" aria-live="polite">{status}</span>
        {rating === 'up' && phase === 'saved' && !noteOpen && !noteSent && (
          <button type="button" className="text-[12px] font-semibold text-brand-purple underline" onClick={() => setNoteOpen(true)}>Add a note</button>
        )}
      </div>

      {noteOpen && rating && (
        <div className="mt-2 space-y-2">
          {rating === 'down' && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="What went wrong">
              {FEEDBACK_REASONS.map(r => (
                <button key={r.tag} type="button" aria-pressed={tag === r.tag} onClick={() => setTag(tag === r.tag ? '' : r.tag)}
                  className={`text-[12px] font-semibold px-2.5 py-1 rounded-full border ${tag === r.tag ? 'bg-purple-50 border-purple-300 text-brand-purple' : 'bg-white border-gray-200 text-gray-600'}`}>{r.label}</button>
              ))}
            </div>
          )}
          <label className="block">
            <span className="sr-only">{rating === 'down' ? 'Tell us more (optional)' : 'Add a note (optional)'}</span>
            <textarea className="input w-full !text-[13px]" rows={2} maxLength={500} value={text} onChange={e => setText(e.target.value)}
              placeholder={rating === 'down' ? 'Anything else we should know? (optional)' : 'What worked well? (optional)'} />
          </label>
          <div className="flex items-center gap-3">
            <button type="button" className="btn-primary !py-1.5 !px-4 text-[12px]" disabled={phase === 'saving' || (!tag && !text.trim())} onClick={sendNote}>Send</button>
            <button type="button" className="text-[12px] text-brand-muted underline" onClick={() => setNoteOpen(false)}>No thanks</button>
            <span className="text-[11px] text-brand-muted ml-auto">{text.length} / 500</span>
          </div>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { apiFetch } from '../lib/apiFetch';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();

type Check = { show: boolean; promptId?: string };

/**
 * One question to the server per visit. The server decides whether to ask (5 or more PUBLISHED posts, and not in
 * the last 90 days) and records that it was shown, so the answer here is final. A card that is still open when the
 * person moves to another page is shown again there, until they answer or dismiss it. After that, never this visit.
 */
let pending: Promise<Check> | null = null;
function checkOnce(): Promise<Check> {
  if (!pending) {
    pending = apiFetch(`${API_URL}/api/feedback/nps`, { method: 'POST', body: JSON.stringify({ step: 'check' }) })
      .then(r => (r.ok ? r.json() : { show: false }))
      .catch(() => { pending = null; return { show: false }; }); // a network error is tried again on the next page
  }
  return pending;
}
const closeForThisVisit = () => { pending = Promise.resolve({ show: false }); };

type Phase = 'hidden' | 'ask' | 'sending' | 'thanks' | 'error';

export default function NpsCard({ className = '' }: { className?: string }) {
  const [promptId, setPromptId] = useState('');
  const [phase, setPhase] = useState<Phase>('hidden');
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState('');

  useEffect(() => {
    let alive = true;
    checkOnce().then(c => { if (alive && c.show && c.promptId) { setPromptId(c.promptId); setPhase('ask'); } });
    return () => { alive = false; };
  }, []);

  const post = async (body: Record<string, unknown>) => {
    const res = await apiFetch(`${API_URL}/api/feedback/nps`, { method: 'POST', body: JSON.stringify({ promptId, ...body }) });
    // 409 means it was already answered somewhere else. Either way the question is done.
    if (!res.ok && res.status !== 409) throw new Error('failed');
  };

  const answer = async () => {
    if (score === null) return;
    setPhase('sending');
    try {
      await post({ step: 'answer', score, comment: comment.trim() || undefined });
      closeForThisVisit(); setPhase('thanks'); window.setTimeout(() => setPhase('hidden'), 4000);
    } catch { setPhase('error'); }
  };
  // Dismissing is instant. If the request is lost the question simply stays unanswered, and it was already counted as shown.
  const dismiss = () => { closeForThisVisit(); setPhase('hidden'); post({ step: 'dismiss' }).catch(() => {}); };

  if (phase === 'hidden') return null;
  if (phase === 'thanks') return <div className={`card p-4 ${className}`} role="status"><p className="text-sm font-bold text-brand-dark">Thank you. That really helps.</p></div>;

  return (
    <section className={`card p-4 ${className}`} aria-labelledby="nps-question" data-testid="nps-card">
      <p id="nps-question" className="text-sm font-bold text-brand-dark">How likely are you to recommend Eclatale to a friend or colleague?</p>
      <div className="grid grid-cols-6 sm:grid-cols-11 gap-1.5 mt-3" role="group" aria-labelledby="nps-question">
        {Array.from({ length: 11 }, (_, n) => (
          <button key={n} type="button" aria-pressed={score === n} aria-label={`${n} out of 10`} onClick={() => setScore(n)}
            className={`min-h-[40px] rounded-lg border text-sm font-bold transition-colors ${score === n ? 'bg-brand-purple text-white border-transparent' : 'bg-white border-gray-200 text-brand-dark hover:border-purple-300'}`}>{n}</button>
        ))}
      </div>
      <div className="flex justify-between text-[11px] text-brand-muted mt-1.5"><span>Not at all likely</span><span>Extremely likely</span></div>
      {score !== null && (
        <label className="block mt-3">
          <span className="text-[12px] font-semibold text-brand-muted">What is the main reason for your score? (optional)</span>
          <textarea className="input w-full mt-1 !text-[13px]" rows={2} maxLength={1000} value={comment} onChange={e => setComment(e.target.value)} />
        </label>
      )}
      {phase === 'error' && <p className="text-[12px] text-red-600 mt-2" role="alert">Could not save that. Please try again.</p>}
      <div className="flex items-center gap-3 mt-3">
        <button type="button" className="btn-primary !py-1.5 !px-4 text-[13px]" disabled={score === null || phase === 'sending'} onClick={answer}>{phase === 'sending' ? 'Sending...' : 'Send'}</button>
        <button type="button" className="text-[12px] text-brand-muted underline" disabled={phase === 'sending'} onClick={dismiss}>Not now</button>
      </div>
    </section>
  );
}

import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  Check, X, Clock, Loader2, ChevronLeft, ChevronRight, Settings2, Pause, Eye, Pencil,
  RotateCcw, Globe, CalendarDays, Sparkles,
} from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { apiFetch } from '../../lib/apiFetch';
import { useToast } from '../../contexts/ToastContext';
import DraftFeedback from '../DraftFeedback';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();
const MAX_LENGTH = 3000;
// Drafts written for you mark any personal detail they cannot know as [ADD: ...].
const PLACEHOLDER_RE = /\[ADD:[^\]]*\]/i;

type ScheduleStatus = 'needs_approval' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled' | null;

interface ScheduledPost {
  id: string;
  content: string;
  scheduled_for: string;
  schedule_status: ScheduleStatus;
}
interface Slot { time: string; days: number[]; }
interface Summary { waitingFuture: string[]; waitingPast: number; approved: number; }

const CALENDAR_STATUSES = ['needs_approval', 'scheduled', 'publishing', 'failed'];
const EDITABLE = ['needs_approval', 'scheduled', 'failed'];
const STATUS_STYLES: Record<string, { label: string; chip: string; text: string; bar: string }> = {
  needs_approval: { label: 'Needs approval', chip: 'bg-[rgba(255,159,10,0.14)] text-amber-700 hover:bg-[rgba(255,159,10,0.22)]', text: 'text-amber-700', bar: 'bg-amber-400' },
  scheduled: { label: 'Approved', chip: 'bg-[rgba(124,92,252,0.08)] text-brand-purple hover:bg-[rgba(124,92,252,0.14)]', text: 'text-brand-purple', bar: 'bg-brand-purple' },
  publishing: { label: 'Publishing', chip: 'bg-[rgba(17,138,178,0.1)] text-brand-blue', text: 'text-brand-blue', bar: 'bg-brand-blue' },
  failed: { label: 'Failed', chip: 'bg-[rgba(255,69,58,0.1)] text-red-500 hover:bg-[rgba(255,69,58,0.16)]', text: 'text-red-500', bar: 'bg-red-400' },
};

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_INDEX = [1, 2, 3, 4, 5, 6, 0];

function monthGrid(year: number, month: number): Date[] {
  const first = new Date(year, month, 1);
  const startOffset = (first.getDay() + 6) % 7;
  const gridStart = new Date(year, month, 1 - startOffset);
  return Array.from({ length: 42 }, (_, i) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i));
}
function weekStartOf(d: Date): Date {
  const offset = (d.getDay() + 6) % 7;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset);
}
function dateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  return `${dateKey(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function firstLine(text: string, max = 40): string {
  return (text || '').split('\n')[0].slice(0, max) || 'Untitled';
}
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || 'Y') + (parts[1]?.[0] || '')).toUpperCase();
}

// ─────────────────────────────────────────────────────────────────────────────
// SIDE PANEL: edit, preview, approve, skip, retry
// ─────────────────────────────────────────────────────────────────────────────

function PostPanel({ post, userId, authorName, callApi, onClose, onChanged }: {
  post: ScheduledPost;
  userId: string;
  authorName: string;
  callApi: (action: string, payload?: Record<string, unknown>) => Promise<any>;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { showToast } = useToast();
  const [draft, setDraft] = useState(post.content || '');
  const [when, setWhen] = useState(toLocalInput(post.scheduled_for));
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState<'' | 'save' | 'approve' | 'skip'>('');

  const status = post.schedule_status || '';
  const editable = EDITABLE.includes(status);
  const textChanged = draft !== (post.content || '');
  const timeChanged = when !== toLocalInput(post.scheduled_for);
  const whenDate = new Date(when);
  const timeValid = when !== '' && !isNaN(whenDate.getTime()) && whenDate.getTime() > Date.now();
  const timePassed = !timeValid;
  const tooLong = draft.length > MAX_LENGTH;
  const empty = draft.trim().length === 0;
  const needsDetail = PLACEHOLDER_RE.test(draft);

  // One update for text and time together, guarded so it cannot touch a post that has started publishing.
  const saveChanges = async (): Promise<boolean> => {
    const patch: Record<string, string> = {};
    if (textChanged) patch.content = draft;
    if (timeChanged && timeValid) patch.scheduled_for = whenDate.toISOString();
    if (Object.keys(patch).length === 0) return true;
    const { data, error } = await supabase.from('posts').update(patch)
      .eq('id', post.id).eq('user_id', userId).in('schedule_status', EDITABLE).select('id');
    if (error || !data?.length) {
      showToast('error', 'This post could not be changed. It may already be publishing.');
      return false;
    }
    return true;
  };

  const handleSave = async () => {
    if (tooLong || empty) return;
    if (timeChanged && !timeValid) { showToast('error', 'Pick a time in the future.'); return; }
    setBusy('save');
    const ok = await saveChanges();
    setBusy('');
    if (!ok) { onChanged(); return; }
    showToast('success', textChanged && status === 'scheduled' ? 'Saved. Approve it again to publish the new text.' : 'Saved.');
    onChanged();
    onClose();
  };

  const handleApprove = async () => {
    if (tooLong || empty || needsDetail) return;
    if (!timeValid) { showToast('error', 'Pick a time in the future first.'); return; }
    setBusy('approve');
    try {
      if (!(await saveChanges())) { onChanged(); setBusy(''); return; }
      await callApi('approve-post', { postId: post.id, scheduledFor: whenDate.toISOString() });
      showToast('success', `Approved. It will publish ${whenDate.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })} at ${timeLabel(whenDate.toISOString())}.`);
      onChanged();
      onClose();
    } catch (e: any) {
      showToast('error', e.message || 'Could not approve this post.');
      onChanged();
    }
    setBusy('');
  };

  const handleSkip = async () => {
    setBusy('skip');
    try {
      await callApi('cancel-scheduled-post', { postId: post.id });
      showToast('success', 'Post skipped. It stays in your history.');
      onChanged();
      onClose();
    } catch (e: any) {
      showToast('error', e.message || 'Could not skip this post.');
    }
    setBusy('');
  };

  const PREVIEW_CHARS = 210;
  const previewText = !expanded && draft.length > PREVIEW_CHARS ? draft.slice(0, PREVIEW_CHARS).trimEnd() : draft;
  const style = STATUS_STYLES[status];

  return (
    <div className="fixed inset-0 z-50 bg-black/30" onClick={onClose}>
      <div role="dialog" aria-label="Post details"
        onClick={e => e.stopPropagation()}
        className="absolute inset-x-0 bottom-0 max-h-[92vh] md:inset-y-0 md:left-auto md:right-0 md:w-[460px] md:max-h-none bg-white rounded-t-2xl md:rounded-none shadow-2xl flex flex-col animate-fadeIn">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[rgba(0,0,0,0.06)]">
          <div>
            <p className={`text-[12px] font-bold ${style?.text || ''}`}>{style?.label || status}</p>
            <p className="text-[11px] text-brand-muted flex items-center gap-1 mt-0.5">
              <Clock size={11} /> {new Date(post.scheduled_for).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-brand-muted hover:text-brand-purple p-1"><X size={18} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {status === 'failed' && (
            <p className="text-[12px] text-red-600 bg-red-50 rounded-xl p-3 leading-relaxed">
              This post did not publish. LinkedIn may still have received it, so check your LinkedIn profile before retrying to avoid a duplicate.
            </p>
          )}
          {status === 'publishing' && (
            <p className="text-[12px] text-brand-blue bg-[rgba(17,138,178,0.08)] rounded-xl p-3">This post is being published right now.</p>
          )}
          {needsDetail && (
            <p className="text-[12px] text-amber-800 bg-[rgba(255,159,10,0.12)] rounded-xl p-3 leading-relaxed">
              This draft needs a real detail from you. Replace each [ADD: ...] note with your own result, story or number, then approve it. Eclatale does not invent these for you.
            </p>
          )}
          {status === 'needs_approval' && timePassed && (
            <p className="text-[12px] text-amber-700 bg-[rgba(255,159,10,0.1)] rounded-xl p-3">The planned time has passed. Pick a new time to approve it.</p>
          )}

          <div className="flex gap-1 p-1 bg-[rgba(124,92,252,0.04)] rounded-xl w-fit">
            <button onClick={() => setMode('edit')}
              className={`text-xs font-semibold px-3 py-1.5 rounded-lg flex items-center gap-1.5 ${mode === 'edit' ? 'bg-white text-brand-dark shadow-sm' : 'text-brand-muted'}`}>
              <Pencil size={12} /> Edit
            </button>
            <button onClick={() => setMode('preview')}
              className={`text-xs font-semibold px-3 py-1.5 rounded-lg flex items-center gap-1.5 ${mode === 'preview' ? 'bg-white text-brand-dark shadow-sm' : 'text-brand-muted'}`}>
              <Eye size={12} /> LinkedIn preview
            </button>
          </div>

          {mode === 'edit' ? (
            <div>
              <textarea value={draft} onChange={e => setDraft(e.target.value)} disabled={!editable} rows={12}
                className="input !text-[14px] w-full leading-relaxed resize-y disabled:opacity-60" />
              <p className={`text-[11px] mt-1 text-right ${tooLong ? 'text-red-500 font-semibold' : 'text-brand-muted'}`}>
                {draft.length} / {MAX_LENGTH}
              </p>
            </div>
          ) : (
            <div className="border border-[rgba(0,0,0,0.1)] rounded-xl p-4">
              <div className="flex items-center gap-2.5 mb-3">
                <div className="w-10 h-10 rounded-full gradient-primary text-white text-sm font-bold flex items-center justify-center">{initials(authorName)}</div>
                <div>
                  <p className="text-[13px] font-bold text-brand-dark leading-tight">{authorName}</p>
                  <p className="text-[11px] text-brand-muted flex items-center gap-1">Now <Globe size={10} /></p>
                </div>
              </div>
              <p className="text-[14px] text-brand-dark leading-relaxed whitespace-pre-wrap">
                {previewText || 'Nothing to preview yet.'}
                {!expanded && draft.length > PREVIEW_CHARS && (
                  <>{'... '}<button onClick={() => setExpanded(true)} className="text-brand-muted hover:text-brand-purple font-semibold">see more</button></>
                )}
              </p>
              {expanded && draft.length > PREVIEW_CHARS && (
                <button onClick={() => setExpanded(false)} className="text-[12px] text-brand-muted hover:text-brand-purple font-semibold mt-2">Show less</button>
              )}
              <p className="text-[10px] text-brand-muted mt-3">Close to how LinkedIn shows it. LinkedIn folds long posts behind "see more".</p>
            </div>
          )}

          {/* Rates the draft the AI wrote. Needs a saved post, which every calendar post is. */}
          {post.content?.trim() && (
            <div className="rounded-xl border border-[rgba(0,0,0,0.08)] -mx-1">
              <DraftFeedback postId={post.id} surface="calendar" compact />
            </div>
          )}

          {editable && (
            <div>
              <label className="text-[11px] font-bold text-brand-muted uppercase tracking-wide block mb-1.5">Publish time</label>
              <input type="datetime-local" value={when} onChange={e => setWhen(e.target.value)}
                className="input !text-[13px] w-full" />
              <p className="text-[10px] text-brand-muted mt-1">Your local time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}).</p>
            </div>
          )}
        </div>

        {editable && (
          <div className="px-5 py-4 border-t border-[rgba(0,0,0,0.06)] space-y-2.5">
            {status === 'scheduled' ? (
              <p className="text-[11px] text-brand-muted">Changing the text sends this post back to Needs approval. Changing only the time keeps it approved.</p>
            ) : null}
            <div className="flex gap-2">
              {(status === 'needs_approval' || status === 'failed') && (
                <button onClick={handleApprove} disabled={!!busy || tooLong || empty || !timeValid || needsDetail}
                  className="btn-primary flex-1 text-sm !py-2.5 disabled:opacity-50">
                  {busy === 'approve' ? <Loader2 size={14} className="animate-spin" /> : status === 'failed' ? <RotateCcw size={14} /> : <Check size={14} />}
                  {status === 'failed' ? 'Retry at this time' : 'Approve'}
                </button>
              )}
              {(textChanged || timeChanged) && (
                <button onClick={handleSave} disabled={!!busy || tooLong || empty || (timeChanged && !timeValid)}
                  className="btn-secondary flex-1 text-sm !py-2.5 disabled:opacity-50">
                  {busy === 'save' ? <Loader2 size={14} className="animate-spin mx-auto" /> : 'Save changes'}
                </button>
              )}
            </div>
            <div className="flex items-center justify-between">
              <a href={`/create?postId=${post.id}`} className="text-[12px] font-semibold text-brand-purple hover:underline">Open in full editor</a>
              <button onClick={handleSkip} disabled={!!busy}
                className="text-[12px] font-semibold text-red-500 hover:underline disabled:opacity-50">
                {busy === 'skip' ? 'Skipping...' : 'Skip this post'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// CALENDAR (month and week views)
// ─────────────────────────────────────────────────────────────────────────────

export default function ApprovalCalendar({ userId }: { userId: string }) {
  const { showToast } = useToast();
  const [view, setView] = useState<'month' | 'week'>('month');
  const [anchor, setAnchor] = useState(() => new Date());
  const [posts, setPosts] = useState<ScheduledPost[]>([]);
  const [summary, setSummary] = useState<Summary>({ waitingFuture: [], waitingPast: 0, approved: 0 });
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [authorName, setAuthorName] = useState('You');
  const [dragOverDay, setDragOverDay] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'' | 'approve' | 'pause'>('');
  const [working, setWorking] = useState(false);
  const [weekAsk, setWeekAsk] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [slotsOpen, setSlotsOpen] = useState(false);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [savingSlots, setSavingSlots] = useState(false);

  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  const grid = useMemo(() => monthGrid(year, month), [year, month]);
  const weekStart = useMemo(() => weekStartOf(anchor), [anchor]);
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i)), [weekStart]);
  const today = dateKey(new Date());

  const range = useMemo(() => {
    if (view === 'week') {
      return [new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() - 1).toISOString(),
        new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 8).toISOString()];
    }
    return [new Date(year, month - 1, 21).toISOString(), new Date(year, month + 2, 10).toISOString()];
  }, [view, weekStart, year, month]);

  const callApi = useCallback(async (action: string, payload: Record<string, unknown> = {}) => {
    const res = await apiFetch(`${API_URL}/api/intelligence`, {
      method: 'POST', body: JSON.stringify({ action, userId, ...payload }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.error) {
      const err: any = new Error(d.message || d.error || 'Something went wrong. Please try again.');
      err.code = d.error;
      throw err;
    }
    return d;
  }, [userId]);

  const loadPosts = useCallback(async () => {
    const { data } = await supabase.from('posts')
      .select('id, content, scheduled_for, schedule_status')
      .eq('user_id', userId).in('schedule_status', CALENDAR_STATUSES)
      .gte('scheduled_for', range[0]).lte('scheduled_for', range[1])
      .order('scheduled_for', { ascending: true });
    setPosts((data as ScheduledPost[]) || []);
    setLoading(false);
  }, [userId, range]);

  const loadSummary = useCallback(async () => {
    const { data } = await supabase.from('posts')
      .select('id, schedule_status, scheduled_for')
      .eq('user_id', userId).in('schedule_status', ['needs_approval', 'scheduled']).limit(1000);
    const now = Date.now();
    const rows = (data as { id: string; schedule_status: string; scheduled_for: string | null }[]) || [];
    const waiting = rows.filter(r => r.schedule_status === 'needs_approval');
    setSummary({
      waitingFuture: waiting.filter(r => r.scheduled_for && new Date(r.scheduled_for).getTime() > now).map(r => r.id),
      waitingPast: waiting.filter(r => !r.scheduled_for || new Date(r.scheduled_for).getTime() <= now).length,
      approved: rows.length - waiting.length,
    });
  }, [userId]);

  const refresh = useCallback(() => { loadPosts(); loadSummary(); }, [loadPosts, loadSummary]);

  useEffect(() => { setLoading(true); loadPosts(); }, [loadPosts]);
  useEffect(() => { loadSummary(); }, [loadSummary]);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      const meta: any = data.user?.user_metadata || {};
      const name = String(meta.full_name || meta.name || '').trim();
      if (name) setAuthorName(name);
    });
    supabase.from('user_schedule_slots').select('slots').eq('user_id', userId).maybeSingle()
      .then(({ data: row }) => { if (row?.slots?.length) setSlots(row.slots); });
  }, [userId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelectedId(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const postsByDay = useMemo(() => {
    const map: Record<string, ScheduledPost[]> = {};
    for (const p of posts) {
      if (!p.scheduled_for) continue;
      (map[dateKey(new Date(p.scheduled_for))] ||= []).push(p);
    }
    return map;
  }, [posts]);

  const selected = posts.find(p => p.id === selectedId) || null;

  const handleApproveAll = async () => {
    setWorking(true);
    try {
      const d = await callApi('approve-all', { postIds: summary.waitingFuture });
      const parts = [`${d.approved} post${d.approved === 1 ? '' : 's'} approved.`];
      if (d.skippedPast) parts.push(`${d.skippedPast} need a new time. Open each one to pick it.`);
      if (d.skippedInvalid) parts.push(`${d.skippedInvalid} need a fix first (empty, too long, or an [ADD: ...] note to fill in).`);
      showToast(d.approved ? 'success' : 'info', parts.join(' '));
    } catch (e: any) {
      showToast('error', e.message || 'Could not approve the posts.');
    }
    setConfirm('');
    setWorking(false);
    refresh();
  };

  const handleGenerateWeek = async () => {
    setDrafting(true);
    try {
      const d = await callApi('generate-week', { count: 3, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      const created: { scheduledFor: string; needsDetail: boolean }[] = d.created || [];
      const needDetail = created.filter(c => c.needsDetail).length;
      const parts = [`${created.length} post${created.length === 1 ? '' : 's'} drafted. Review each one, then approve it.`];
      if (needDetail) parts.push(`${needDetail} need${needDetail === 1 ? 's' : ''} a real detail from you first.`);
      if (d.failed) parts.push(`${d.failed} could not be written this time.`);
      showToast('success', parts.join(' '));
      if (created[0]?.scheduledFor) setAnchor(new Date(created[0].scheduledFor));
      setWeekAsk(false);
    } catch (e: any) {
      if (e.code === 'feature_locked') {
        showToast('info', 'Generate my week is part of the Individual plan.', { action: { label: 'Upgrade', onClick: () => { window.location.href = '/pricing'; } } });
      } else {
        showToast('error', e.message || 'Could not draft your posts. Please try again.');
      }
    }
    setDrafting(false);
    refresh();
  };

  const handlePauseAll = async () => {
    setWorking(true);
    try {
      const d = await callApi('pause-all-scheduled');
      showToast('success', `Paused ${d.paused} post${d.paused === 1 ? '' : 's'}. Nothing will publish until you approve again.`);
    } catch (e: any) {
      showToast('error', e.message || 'Could not pause the posts.');
    }
    setConfirm('');
    setWorking(false);
    refresh();
  };

  const handleDrop = async (day: Date) => {
    setDragOverDay(null);
    if (!draggingId) return;
    const post = posts.find(p => p.id === draggingId);
    setDraggingId(null);
    if (!post) return;
    const original = new Date(post.scheduled_for);
    const next = new Date(day.getFullYear(), day.getMonth(), day.getDate(), original.getHours(), original.getMinutes());
    if (dateKey(next) === dateKey(original)) return;
    if (next.getTime() < Date.now()) { showToast('error', "Can't move a post into the past."); return; }
    const nextIso = next.toISOString();
    setPosts(prev => prev.map(p => p.id === post.id ? { ...p, scheduled_for: nextIso } : p));
    const { data: moved } = await supabase.from('posts').update({ scheduled_for: nextIso })
      .eq('id', post.id).eq('user_id', userId).in('schedule_status', ['scheduled', 'needs_approval']).select('id');
    if (!moved?.length) showToast('error', 'That post could not be moved.');
    refresh();
  };

  const saveSlots = async () => {
    setSavingSlots(true);
    await supabase.from('user_schedule_slots').upsert({ user_id: userId, slots, updated_at: new Date().toISOString() });
    setSavingSlots(false);
  };
  const addSlot = () => setSlots(s => [...s, { time: '12:00', days: [0, 1, 2, 3, 4, 5, 6] }]);
  const removeSlot = (i: number) => setSlots(s => s.filter((_, si) => si !== i));
  const toggleSlotDay = (i: number, day: number) => setSlots(s => s.map((slot, si) =>
    si === i ? { ...slot, days: slot.days.includes(day) ? slot.days.filter(d => d !== day) : [...slot.days, day] } : slot
  ));

  const step = (dir: 1 | -1) => {
    if (view === 'month') setAnchor(new Date(year, month + dir, 1));
    else setAnchor(new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 7 * dir));
  };

  const title = view === 'month'
    ? anchor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    : `${weekDays[0].toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} to ${weekDays[6].toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;

  const chipDraggable = (p: ScheduledPost) => p.schedule_status === 'scheduled' || p.schedule_status === 'needs_approval';
  const waitingCount = summary.waitingFuture.length;

  return (
    <>
      {/* Approval bar */}
      {(waitingCount > 0 || summary.waitingPast > 0 || summary.approved > 0) && (
        <div className="card !p-4 mb-5 flex flex-wrap items-center gap-3">
          <div className="flex-1 min-w-[220px]">
            {waitingCount > 0 ? (
              <p className="text-sm font-bold text-brand-dark">{waitingCount} post{waitingCount === 1 ? '' : 's'} waiting for your approval</p>
            ) : (
              <p className="text-sm font-bold text-brand-dark">Nothing is waiting for approval</p>
            )}
            <p className="text-[12px] text-brand-muted mt-0.5">
              {summary.approved} approved and set to publish automatically.
              {summary.waitingPast > 0 ? ` ${summary.waitingPast} need a new time because the planned time passed.` : ''}
            </p>
          </div>
          {confirm === '' && (
            <div className="flex items-center gap-2">
              {summary.approved > 0 && (
                <button onClick={() => setConfirm('pause')} className="btn-secondary text-xs !py-2 !px-3.5 flex items-center gap-1.5">
                  <Pause size={13} /> Pause all
                </button>
              )}
              {waitingCount > 0 && (
                <button onClick={() => setConfirm('approve')} className="btn-primary text-xs !py-2 !px-4 flex items-center gap-1.5">
                  <Check size={13} /> Approve all ({waitingCount})
                </button>
              )}
            </div>
          )}
          {confirm === 'approve' && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[12px] text-brand-dark">Publish {waitingCount} post{waitingCount === 1 ? '' : 's'} automatically at their times?</span>
              <button onClick={handleApproveAll} disabled={working} className="btn-primary text-xs !py-2 !px-4">
                {working ? <Loader2 size={13} className="animate-spin" /> : 'Yes, approve'}
              </button>
              <button onClick={() => setConfirm('')} disabled={working} className="text-xs font-semibold text-brand-muted hover:underline">Cancel</button>
            </div>
          )}
          {confirm === 'pause' && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[12px] text-brand-dark">Move {summary.approved} approved post{summary.approved === 1 ? '' : 's'} back to Needs approval?</span>
              <button onClick={handlePauseAll} disabled={working} className="btn-primary text-xs !py-2 !px-4">
                {working ? <Loader2 size={13} className="animate-spin" /> : 'Yes, pause'}
              </button>
              <button onClick={() => setConfirm('')} disabled={working} className="text-xs font-semibold text-brand-muted hover:underline">Keep</button>
            </div>
          )}
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <h2 className="text-xl md:text-2xl font-extrabold text-brand-dark">{title}</h2>
        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="flex gap-1 p-1 bg-[rgba(124,92,252,0.04)] rounded-xl mr-1">
            {(['month', 'week'] as const).map(v => (
              <button key={v} onClick={() => setView(v)}
                className={`text-xs font-semibold px-3 py-1.5 rounded-lg capitalize ${view === v ? 'bg-white text-brand-dark shadow-sm' : 'text-brand-muted'}`}>
                {v}
              </button>
            ))}
          </div>
          <button onClick={() => step(-1)} aria-label={view === 'month' ? 'Previous month' : 'Previous week'}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-brand-muted hover:text-brand-purple hover:bg-[rgba(124,92,252,0.06)] transition-colors">
            <ChevronLeft size={16} />
          </button>
          <button onClick={() => setAnchor(new Date())}
            className="text-xs font-semibold text-brand-purple px-2.5 py-1.5 rounded-lg hover:bg-[rgba(124,92,252,0.06)] transition-colors">
            Today
          </button>
          <button onClick={() => step(1)} aria-label={view === 'month' ? 'Next month' : 'Next week'}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-brand-muted hover:text-brand-purple hover:bg-[rgba(124,92,252,0.06)] transition-colors">
            <ChevronRight size={16} />
          </button>
          <button onClick={() => setSlotsOpen(true)} className="btn-secondary text-sm !py-2 !px-4 flex items-center gap-1.5 ml-1">
            <Settings2 size={14} /> Posting times
          </button>
          <button onClick={() => setWeekAsk(o => !o)} disabled={drafting} className="btn-primary text-sm !py-2 !px-4 flex items-center gap-1.5">
            <Sparkles size={14} /> Generate my week
          </button>
        </div>
      </div>

      {weekAsk && (
        <div className="card !p-4 mb-5">
          {drafting ? (
            <p className="text-sm text-brand-dark flex items-center gap-2">
              <Loader2 size={15} className="animate-spin" /> Writing your next 3 posts. This takes about 30 seconds, please keep this page open.
            </p>
          ) : (
            <>
              <p className="text-sm font-bold text-brand-dark">Draft your next 3 posts?</p>
              <p className="text-[12px] text-brand-muted mt-1 leading-relaxed">
                Eclatale writes them in your voice and places them on your next free posting days, using your posting times. They arrive as Needs approval, and nothing publishes until you approve each one.
                Where a post needs a real result or story from you, it is marked with an [ADD: ...] note for you to fill in. You can draft up to 6 posts in any 7 days.
              </p>
              <div className="flex items-center gap-2 mt-3">
                <button onClick={handleGenerateWeek} className="btn-primary text-xs !py-2 !px-4 flex items-center gap-1.5">
                  <Sparkles size={13} /> Draft 3 posts
                </button>
                <button onClick={() => setWeekAsk(false)} className="text-xs font-semibold text-brand-muted hover:underline">Cancel</button>
              </div>
            </>
          )}
        </div>
      )}

      {view === 'month' ? (
        <div className="grid grid-cols-7 gap-px bg-[rgba(0,0,0,0.06)] rounded-2xl overflow-hidden border border-[rgba(0,0,0,0.06)]">
          {WEEKDAYS.map(d => (
            <div key={d} className="bg-[rgba(124,92,252,0.03)] text-center py-2 text-[11px] font-bold text-brand-muted uppercase tracking-wide">{d}</div>
          ))}
          {grid.map((day, i) => {
            const inMonth = day.getMonth() === month;
            const k = dateKey(day);
            const dayPosts = postsByDay[k] || [];
            return (
              <div key={i}
                onDragOver={e => { e.preventDefault(); setDragOverDay(k); }}
                onDragLeave={() => setDragOverDay(prev => prev === k ? null : prev)}
                onDrop={e => { e.preventDefault(); handleDrop(day); }}
                className={`min-h-[110px] p-1.5 flex flex-col gap-1 transition-colors ${inMonth ? 'bg-white' : 'bg-[rgba(0,0,0,0.015)]'} ${dragOverDay === k ? 'bg-[rgba(124,92,252,0.08)]' : ''}`}>
                <div className="flex items-center justify-between">
                  <span className={`text-[11px] font-semibold w-5 h-5 flex items-center justify-center rounded-full ${k === today ? 'gradient-primary text-white' : inMonth ? 'text-brand-dark' : 'text-[#C4C4C4]'}`}>
                    {day.getDate()}
                  </span>
                  <a href={`/create?scheduleDate=${k}`} aria-label={`Schedule a post for ${k}`}
                    className="text-[13px] leading-none text-brand-muted hover:text-brand-purple opacity-0 hover:opacity-100 focus:opacity-100 transition-opacity">+</a>
                </div>
                <div className="flex-1 flex flex-col gap-1 overflow-hidden">
                  {dayPosts.slice(0, 3).map(p => (
                    <button key={p.id} draggable={chipDraggable(p)}
                      title={STATUS_STYLES[p.schedule_status || '']?.label}
                      onDragStart={() => setDraggingId(p.id)} onDragEnd={() => setDraggingId(null)}
                      onClick={() => setSelectedId(p.id)}
                      className={`text-left text-[10px] leading-snug px-1.5 py-1 rounded-md font-medium truncate cursor-pointer transition-opacity ${STATUS_STYLES[p.schedule_status || '']?.chip || ''} ${draggingId === p.id ? 'opacity-30' : ''}`}>
                      {timeLabel(p.scheduled_for)} · {firstLine(p.content)}
                    </button>
                  ))}
                  {dayPosts.length > 3 && (
                    <button onClick={() => { setAnchor(day); setView('week'); }} className="text-[10px] text-brand-muted px-1.5 text-left hover:text-brand-purple">
                      +{dayPosts.length - 3} more
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-7 gap-2">
          {weekDays.map((day, i) => {
            const k = dateKey(day);
            const dayPosts = postsByDay[k] || [];
            return (
              <div key={k}
                onDragOver={e => { e.preventDefault(); setDragOverDay(k); }}
                onDragLeave={() => setDragOverDay(prev => prev === k ? null : prev)}
                onDrop={e => { e.preventDefault(); handleDrop(day); }}
                className={`rounded-2xl border border-[rgba(0,0,0,0.06)] p-2.5 min-h-[160px] flex flex-col gap-2 ${dragOverDay === k ? 'bg-[rgba(124,92,252,0.08)]' : 'bg-white'}`}>
                <div className="flex items-center justify-between">
                  <span className={`text-[11px] font-bold uppercase tracking-wide ${k === today ? 'text-brand-purple' : 'text-brand-muted'}`}>
                    {WEEKDAYS[i]} {day.getDate()}
                  </span>
                  <a href={`/create?scheduleDate=${k}`} aria-label={`Schedule a post for ${k}`} className="text-[13px] leading-none text-brand-muted hover:text-brand-purple">+</a>
                </div>
                {dayPosts.length === 0 && <p className="text-[11px] text-[#C4C4C4]">Nothing planned</p>}
                {dayPosts.map(p => {
                  const st = STATUS_STYLES[p.schedule_status || ''];
                  return (
                    <button key={p.id} draggable={chipDraggable(p)}
                      onDragStart={() => setDraggingId(p.id)} onDragEnd={() => setDraggingId(null)}
                      onClick={() => setSelectedId(p.id)}
                      className={`text-left rounded-xl border border-[rgba(0,0,0,0.06)] overflow-hidden flex hover:shadow-sm transition-shadow ${draggingId === p.id ? 'opacity-30' : ''}`}>
                      <span className={`w-1 shrink-0 ${st?.bar || 'bg-gray-300'}`} />
                      <span className="p-2 min-w-0">
                        <span className={`block text-[10px] font-bold ${st?.text || ''}`}>{timeLabel(p.scheduled_for)} · {st?.label}{PLACEHOLDER_RE.test(p.content || '') ? ' · Add your detail' : ''}</span>
                        <span className="block text-[12px] text-brand-dark leading-snug line-clamp-4 whitespace-pre-wrap break-words">{(p.content || '').slice(0, 160)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap gap-3 mt-3">
        {CALENDAR_STATUSES.map(k => (
          <span key={k} className={`text-[11px] font-semibold ${STATUS_STYLES[k].text}`}>{STATUS_STYLES[k].label}</span>
        ))}
      </div>

      {loading && (
        <p className="text-[12px] text-brand-muted mt-3 flex items-center gap-1.5">
          <Loader2 size={11} className="animate-spin" /> Loading scheduled posts...
        </p>
      )}
      {!loading && posts.length === 0 && summary.approved === 0 && waitingCount === 0 && (
        <p className="text-[13px] text-brand-muted mt-4 flex items-center gap-2">
          <CalendarDays size={15} /> No posts planned here yet. Click Generate my week, schedule one from Create, or click the + on any day.
        </p>
      )}
      <p className="text-[11px] text-brand-muted mt-4">
        Click a post to edit, preview, approve or skip it. Drag a post onto another day to move it (same time of day is kept). Times shown in your local time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}).
      </p>

      {selected && (
        <PostPanel key={selected.id + selected.schedule_status + selected.content.length} post={selected}
          userId={userId} authorName={authorName} callApi={callApi}
          onClose={() => setSelectedId(null)} onChanged={refresh} />
      )}

      {/* Posting times editor */}
      {slotsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={() => setSlotsOpen(false)}>
          <div className="card !p-5 w-full max-w-lg animate-fadeIn" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <span className="text-[14px] font-bold text-brand-dark">Your posting times</span>
              <button onClick={() => setSlotsOpen(false)} aria-label="Close" className="text-brand-muted hover:text-brand-purple"><X size={16} /></button>
            </div>
            <p className="text-[11px] text-brand-muted mb-3">
              These are the default times Eclatale suggests when you schedule a post. Times are in your local time zone.
            </p>
            <div className="overflow-x-auto -mx-1 px-1">
              <table className="w-full text-center border-collapse min-w-[420px]">
                <thead>
                  <tr>
                    <th className="text-[10px] font-bold text-brand-muted text-left pb-2">Time</th>
                    {WEEKDAYS.map(d => <th key={d} className="text-[10px] font-bold text-brand-muted pb-2">{d}</th>)}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {slots.map((slot, i) => (
                    <tr key={i}>
                      <td className="py-1">
                        <input type="time" value={slot.time}
                          onChange={e => setSlots(s => s.map((sl, si) => si === i ? { ...sl, time: e.target.value } : sl))}
                          className="text-[12px] border-0 bg-[rgba(0,0,0,0.03)] rounded-lg px-2 py-1 w-[90px]" />
                      </td>
                      {WEEKDAY_INDEX.map(jsDay => (
                        <td key={jsDay} className="py-1">
                          <input type="checkbox" checked={slot.days.includes(jsDay)} onChange={() => toggleSlotDay(i, jsDay)}
                            className="w-4 h-4 accent-[#7C5CFC] cursor-pointer" />
                        </td>
                      ))}
                      <td>
                        <button onClick={() => removeSlot(i)} aria-label="Remove time slot" className="text-brand-muted hover:text-red-500 p-1"><X size={13} /></button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {slots.length === 0 && <p className="text-[11px] text-brand-muted py-3 text-center">No posting times set yet.</p>}
            <div className="flex items-center justify-between mt-3">
              <button onClick={addSlot} className="text-[12px] font-semibold text-brand-purple hover:underline">+ Add a time slot</button>
              <button onClick={saveSlots} disabled={savingSlots} className="btn-primary text-xs !py-2 !px-4">
                {savingSlots ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Save
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

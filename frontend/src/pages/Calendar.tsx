import React, { useEffect, useState, useMemo } from 'react';
import { createClient } from '@supabase/supabase-js';
import {
  Copy, Check, Trash2, Globe, FileText, MessageCircle, Image, Clock, Loader2,
  Sparkles, CalendarDays, X, Search, Edit3,
} from 'lucide-react';
import { copyToClipboard } from '../utils/clipboard';
import { useFeatureGate } from '../hooks/useFeatureGate';
import AppShell from '../components/AppShell';
import EmptyState from '../components/EmptyState';
import { useToast } from '../contexts/ToastContext';
import { apiFetch } from '../lib/apiFetch';
import ApprovalCalendar from '../components/calendar/ApprovalCalendar';

const supabase = createClient(
  process.env.REACT_APP_SUPABASE_URL!,
  process.env.REACT_APP_SUPABASE_ANON_KEY!
);
const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();

// ─────────────────────────────────────────────────────────────────────────────
// SHARED TYPES
// ─────────────────────────────────────────────────────────────────────────────

type ScheduleStatus = 'needs_approval' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled' | null;

interface Post {
  id: string;
  content: string;
  topic: string;
  tone: string;
  content_type: string;
  source: string;
  status: string;
  published_at: string | null;
  linkedin_post_urn: string | null;
  created_at: string;
  scheduled_for?: string | null;
  schedule_status?: ScheduleStatus;
}

interface Analysis {
  post_id: string;
  hook_type: string;
  tone_detected: string;
  readability_score: number;
  topic_tags: string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// ALL POSTS TAB (formerly /history)
// ─────────────────────────────────────────────────────────────────────────────

const HOOK_LABELS: Record<string, string> = {
  question: 'Question hook', bold_statement: 'Bold statement', story: 'Story',
  statistic: 'Statistic', contrarian: 'Contrarian', list_preview: 'List preview',
};
const TONE_DETECTED_LABELS: Record<string, string> = {
  professional: 'Professional', casual: 'Casual',
  inspirational: 'Inspirational', data_driven: 'Data-driven',
};
const TYPE_ICONS: Record<string, React.ReactNode> = {
  'linkedin-post': <Globe size={14} />, 'linkedin-article': <FileText size={14} />,
  'twitter-thread': <MessageCircle size={14} />, 'instagram-caption': <Image size={14} />,
};
const TYPE_LABELS: Record<string, string> = {
  'linkedin-post': 'LinkedIn Post', 'linkedin-article': 'Article',
  'twitter-thread': 'X Thread', 'instagram-caption': 'Instagram',
};
const TONE_LABELS: Record<string, string> = {
  professional: 'Professional', casual: 'Casual',
  inspirational: 'Inspirational', 'data-driven': 'Data-Driven',
};

function readabilityColor(score: number): string {
  if (score >= 70) return 'bg-[rgba(6,214,160,0.1)] text-brand-teal';
  if (score >= 40) return 'bg-[rgba(255,159,10,0.12)] text-amber-600';
  return 'bg-[rgba(255,69,58,0.1)] text-red-500';
}

function formatCountdown(target: string): string {
  const ms = new Date(target).getTime() - Date.now();
  if (ms <= 0) return 'due now';
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `in ${mins} min${mins === 1 ? '' : 's'}`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `in ${hours} hour${hours === 1 ? '' : 's'}, ${mins % 60} min`;
  const days = Math.floor(hours / 24);
  return `in ${days} day${days === 1 ? '' : 's'}, ${hours % 24} hour${hours % 24 === 1 ? '' : 's'}`;
}

function formatRelDate(dateStr: string): string {
  const d = new Date(dateStr);
  const diffMins = Math.floor((Date.now() - d.getTime()) / 60000);
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const PAGE_SIZE = 20;
const HISTORY_LIMIT = 10;

function AllPostsTab({ userId }: { userId: string }) {
  const { showToast } = useToast();
  const [posts, setPosts] = useState<Post[]>([]);
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [analytics, setAnalytics] = useState<Record<string, Analysis>>({});
  const [filterHook, setFilterHook] = useState('');
  const [filterTone, setFilterTone] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'date' | 'readability'>('date');
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [, forceTick] = useState(0);

  useEffect(() => {
    const t = setInterval(() => forceTick(n => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    (async () => {
      const { data } = await supabase
        .from('posts').select('*').eq('user_id', userId)
        .order('created_at', { ascending: false });
      setPosts(data || []);
      setLoading(false);
      try {
        const { data: rows } = await supabase
          .from('post_analytics')
          .select('post_id, hook_type, tone_detected, readability_score, topic_tags')
          .eq('user_id', userId);
        if (rows) {
          const map: Record<string, Analysis> = {};
          for (const r of rows as any[]) map[r.post_id] = r;
          setAnalytics(map);
        }
      } catch { /* analytics table may not exist yet */ }
    })();
  }, [userId]);

  useEffect(() => { setVisibleCount(PAGE_SIZE); }, [filterHook, filterTone, selectedTags, searchQuery, sortBy]);

  const handleCancelScheduled = async (postId: string) => {
    setCancelingId(postId);
    try {
      const res = await apiFetch(`${API_URL}/api/schedule/cancel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, postId }),
      });
      const d = await res.json();
      if (d.error) throw new Error(d.error);
      setPosts(prev => prev.map(p => p.id === postId ? { ...p, schedule_status: 'cancelled', scheduled_for: null } : p));
    } catch (err: any) {
      showToast('error', err.message || 'Could not cancel scheduled post.');
    }
    setCancelingId(null);
  };

  const handleCopy = (post: Post) => {
    copyToClipboard(post.content);
    setCopiedId(post.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleDelete = async (postId: string) => {
    setDeleting(postId);
    const { error } = await supabase.from('posts').delete().eq('id', postId);
    if (error) {
      showToast('error', "Couldn't delete that post. Please try again.");
    } else {
      setPosts(prev => prev.filter(p => p.id !== postId));
      showToast('success', 'Post deleted.');
    }
    setDeleting(null);
  };

  const { hookOptions, toneOptions, tagCounts } = useMemo(() => {
    const hooks = new Set<string>(), tones = new Set<string>();
    const tags: Record<string, number> = {};
    Object.values(analytics).forEach(a => {
      if (a.hook_type) hooks.add(a.hook_type);
      if (a.tone_detected) tones.add(a.tone_detected);
      (a.topic_tags || []).forEach(t => { tags[t] = (tags[t] || 0) + 1; });
    });
    return {
      hookOptions: Array.from(hooks),
      toneOptions: Array.from(tones),
      tagCounts: Object.entries(tags).sort((a, b) => b[1] - a[1]),
    };
  }, [analytics]);

  const toggleTag = (tag: string) => setSelectedTags(prev =>
    prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
  );

  const visiblePosts = useMemo(() => {
    let list = [...posts];
    if (filterHook) list = list.filter(p => analytics[p.id]?.hook_type === filterHook);
    if (filterTone) list = list.filter(p => analytics[p.id]?.tone_detected === filterTone);
    if (selectedTags.length) list = list.filter(p => selectedTags.every(t => (analytics[p.id]?.topic_tags || []).includes(t)));
    const q = searchQuery.trim();
    if (q.startsWith('#')) {
      const tq = q.slice(1).toLowerCase();
      if (tq) list = list.filter(p => (analytics[p.id]?.topic_tags || []).some(t => t.toLowerCase().includes(tq)));
    } else if (q) {
      list = list.filter(p => p.content.toLowerCase().includes(q.toLowerCase()) || p.topic?.toLowerCase().includes(q.toLowerCase()));
    }
    if (sortBy === 'readability') {
      list.sort((a, b) => (analytics[b.id]?.readability_score || 0) - (analytics[a.id]?.readability_score || 0));
    }
    return list;
  }, [posts, analytics, filterHook, filterTone, selectedTags, searchQuery, sortBy]);

  const { tier } = useFeatureGate('contentHistoryLimit');
  const isLimited = tier === 'free' && visiblePosts.length > HISTORY_LIMIT;
  const shownPosts = isLimited ? visiblePosts.slice(0, HISTORY_LIMIT) : visiblePosts.slice(0, visibleCount);
  const hasMore = !isLimited && visiblePosts.length > shownPosts.length;
  const hasAnalytics = Object.keys(analytics).length > 0;

  if (loading) return (
    <div className="space-y-4">{[1, 2, 3].map(i => <div key={i} className="skeleton h-32 w-full" />)}</div>
  );

  if (posts.length === 0) return (
    <EmptyState
      icon={<FileText size={26} />}
      heading="No content yet"
      subtext="Generate your first post and it will appear here."
      cta={{ label: 'Create your first post', href: '/create' }}
    />
  );

  return (
    <div className="space-y-4">
      {/* Search */}
      <div className="relative">
        <Search size={15} className="absolute left-4 top-1/2 -translate-y-1/2 text-brand-muted" />
        <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)}
          placeholder="Search posts, or type # to search tags..."
          className="input !pl-11 !text-sm w-full" />
      </div>

      {/* Tag browser */}
      {tagCounts.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {tagCounts.slice(0, 20).map(([tag, count]) => (
            <button key={tag} onClick={() => toggleTag(tag)}
              className={`text-[11px] font-semibold px-2.5 py-1.5 rounded-full border transition-colors flex items-center gap-1 ${
                selectedTags.includes(tag)
                  ? 'border-brand-purple bg-[rgba(124,92,252,0.08)] text-brand-purple'
                  : 'border-[rgba(0,0,0,0.08)] text-brand-muted hover:border-brand-purple/40'
              }`}>
              {tag} <span className="opacity-60">{count}</span>
            </button>
          ))}
        </div>
      )}

      {/* Filter / sort bar */}
      {hasAnalytics && (
        <div className="card p-4 flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold text-brand-muted uppercase tracking-wide flex items-center gap-1">
            <Sparkles size={11} /> Filter
          </span>
          {hookOptions.length > 0 && (
            <select value={filterHook} onChange={e => setFilterHook(e.target.value)}
              className="text-xs rounded-lg border border-[rgba(124,92,252,0.15)] px-2 py-1.5 bg-white text-brand-dark">
              <option value="">All hooks</option>
              {hookOptions.map(h => <option key={h} value={h}>{HOOK_LABELS[h] || h}</option>)}
            </select>
          )}
          {toneOptions.length > 0 && (
            <select value={filterTone} onChange={e => setFilterTone(e.target.value)}
              className="text-xs rounded-lg border border-[rgba(124,92,252,0.15)] px-2 py-1.5 bg-white text-brand-dark">
              <option value="">All tones</option>
              {toneOptions.map(t => <option key={t} value={t}>{TONE_DETECTED_LABELS[t] || t}</option>)}
            </select>
          )}
          <div className="flex-1" />
          <select value={sortBy} onChange={e => setSortBy(e.target.value as any)}
            className="text-xs rounded-lg border border-[rgba(124,92,252,0.15)] px-2 py-1.5 bg-white text-brand-dark">
            <option value="date">Newest first</option>
            <option value="readability">Highest readability</option>
          </select>
          {(filterHook || filterTone || selectedTags.length > 0 || searchQuery) && (
            <button onClick={() => { setFilterHook(''); setFilterTone(''); setSelectedTags([]); setSearchQuery(''); }}
              className="text-xs text-brand-purple font-semibold hover:underline">
              Clear
            </button>
          )}
        </div>
      )}

      {/* Post cards */}
      {shownPosts.map(post => {
        const isExpanded = expandedId === post.id;
        const analysis = analytics[post.id];
        const preview = post.content.length > 200 && !isExpanded
          ? post.content.substring(0, 200) + '...'
          : post.content;

        return (
          <div key={post.id} className="card card-hover p-6">
            {/* Header */}
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="badge bg-[rgba(124,92,252,0.08)] text-brand-purple text-[11px]">
                  {TYPE_ICONS[post.content_type]} {TYPE_LABELS[post.content_type] || post.content_type}
                </span>
                {post.tone && (
                  <span className="badge bg-[rgba(247,37,133,0.08)] text-brand-pink text-[11px]">
                    {TONE_LABELS[post.tone] || post.tone}
                  </span>
                )}
                {post.source === 'guided' && (
                  <span className="badge bg-[rgba(255,107,53,0.08)] text-brand-orange text-[11px]">Guided</span>
                )}
                {post.status === 'published' && (
                  <span className="badge bg-[rgba(6,214,160,0.08)] text-brand-teal text-[11px]">Published</span>
                )}
                {post.schedule_status === 'scheduled' && post.scheduled_for && (
                  <span className="badge bg-[rgba(17,138,178,0.08)] text-brand-blue text-[11px]">
                    <CalendarDays size={11} /> Scheduled {formatCountdown(post.scheduled_for)}
                  </span>
                )}
                {post.schedule_status === 'needs_approval' && (
                  <span className="badge bg-[rgba(255,159,10,0.12)] text-amber-700 text-[11px]">Needs approval</span>
                )}
                {post.schedule_status === 'publishing' && (
                  <span className="badge bg-[rgba(17,138,178,0.08)] text-brand-blue text-[11px]">Publishing</span>
                )}
                {post.schedule_status === 'failed' && (
                  <span className="badge bg-[rgba(255,69,58,0.08)] text-red-500 text-[11px]">Scheduling failed</span>
                )}
              </div>
              <div className="flex items-center gap-1 text-brand-muted text-xs font-medium">
                <Clock size={12} /> {formatRelDate(post.created_at)}
              </div>
            </div>

            {post.topic && (
              <p className="text-xs font-semibold text-brand-muted uppercase tracking-wide mb-2">{post.topic}</p>
            )}

            <div className="whitespace-pre-wrap text-brand-dark text-[14px] leading-relaxed mb-4 cursor-pointer"
              onClick={() => setExpandedId(isExpanded ? null : post.id)}>
              {preview}
            </div>
            {post.content.length > 200 && (
              <button onClick={() => setExpandedId(isExpanded ? null : post.id)}
                className="text-xs text-brand-purple font-semibold mb-3 hover:underline">
                {isExpanded ? 'Show less' : 'Show more'}
              </button>
            )}

            {/* Semantic badges */}
            {analysis ? (
              <div className="flex items-center gap-1.5 flex-wrap mb-3">
                {analysis.hook_type && (
                  <span className="badge bg-[rgba(124,92,252,0.06)] text-brand-purple text-[10px]">
                    🪝 {HOOK_LABELS[analysis.hook_type] || analysis.hook_type}
                  </span>
                )}
                {analysis.tone_detected && (
                  <span className="badge bg-[rgba(124,92,252,0.06)] text-brand-dark text-[10px]">
                    🎙 {TONE_DETECTED_LABELS[analysis.tone_detected] || analysis.tone_detected}
                  </span>
                )}
                {typeof analysis.readability_score === 'number' && (
                  <span className={`badge text-[10px] ${readabilityColor(analysis.readability_score)}`}>
                    📖 {analysis.readability_score}
                  </span>
                )}
                {(analysis.topic_tags || []).map(t => (
                  <span key={t} className="badge bg-[rgba(247,37,133,0.06)] text-brand-pink text-[10px]">{t}</span>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-1.5 mb-3">
                <span className="badge bg-[rgba(124,92,252,0.05)] text-brand-muted text-[10px] inline-flex items-center gap-1">
                  <Loader2 size={9} className="animate-spin" /> Analyzing...
                </span>
              </div>
            )}

            {/* Footer */}
            <div className="flex items-center justify-between pt-3 border-t border-[rgba(124,92,252,0.06)]">
              <span className="text-xs text-brand-muted">
                {post.content.length} chars
                {post.status === 'published' && post.linkedin_post_urn && (
                  <a href={`https://www.linkedin.com/feed/update/${post.linkedin_post_urn}`}
                    target="_blank" rel="noopener noreferrer"
                    className="ml-2 text-brand-teal hover:underline">
                    View on LinkedIn
                  </a>
                )}
              </span>
              <div className="flex items-center gap-2">
                {post.schedule_status === 'scheduled' && (
                  <button onClick={() => handleCancelScheduled(post.id)} disabled={cancelingId === post.id}
                    className="btn-ghost !py-1.5 !px-3 text-xs !text-red-400 !border-red-100 hover:!bg-red-50">
                    {cancelingId === post.id ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />}
                    Cancel
                  </button>
                )}
                <a href={`/create?postId=${post.id}`} className="btn-ghost !py-1.5 !px-3 text-xs">
                  <Edit3 size={13} /> Edit
                </a>
                <button onClick={() => handleCopy(post)} className="btn-ghost !py-1.5 !px-3 text-xs">
                  {copiedId === post.id ? <Check size={13} className="text-brand-teal" /> : <Copy size={13} />}
                  {copiedId === post.id ? 'Copied' : 'Copy'}
                </button>
                <button onClick={() => handleDelete(post.id)} disabled={deleting === post.id}
                  className="btn-ghost !py-1.5 !px-3 text-xs !text-red-400 !border-red-100 hover:!bg-red-50">
                  {deleting === post.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                  Delete
                </button>
              </div>
            </div>
          </div>
        );
      })}

      {isLimited && (
        <div className="card p-6 text-center border-2 border-dashed border-[rgba(124,92,252,0.2)]">
          <p className="text-sm font-bold text-brand-dark mb-1">
            {visiblePosts.length - HISTORY_LIMIT} more post{visiblePosts.length - HISTORY_LIMIT === 1 ? '' : 's'} in your history
          </p>
          <p className="text-xs text-brand-muted mb-4">
            Free plans show your 10 most recent posts. Upgrade to see everything.
          </p>
          <a href="/pricing" className="btn-primary text-sm !py-2 !px-5 inline-flex">Upgrade Now</a>
        </div>
      )}
      {hasMore && (
        <button onClick={() => setVisibleCount(c => c + PAGE_SIZE)} className="btn-secondary w-full text-sm !py-3">
          Load more ({visiblePosts.length - shownPosts.length} remaining)
        </button>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PAGE SHELL
// ─────────────────────────────────────────────────────────────────────────────

type CalTab = 'posts' | 'calendar';

/**
 * Opened from a "Fill Wed" button in the Monday Brief: three ideas for that
 * day, taken from the stories in that email. Each opens /create on the topic.
 */
function BriefDayIdeas() {
  const [state] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    return { day: p.get('day') || '', brief: p.get('brief') || '' };
  });
  const [ideas, setIdeas] = useState<{ id: string; title: string; summary: string; source: string }[] | null>(null);

  useEffect(() => {
    if (!state.brief) return;
    apiFetch(`${API_URL}/api/monday-brief/day-ideas?send=${encodeURIComponent(state.brief)}`)
      .then(r => r.json()).then(d => setIdeas(Array.isArray(d.ideas) ? d.ideas : []))
      .catch(() => setIdeas([]));
  }, [state.brief]);

  if (!state.brief || !ideas?.length) return null;
  const dayLabel = /^\d{4}-\d{2}-\d{2}$/.test(state.day)
    ? new Date(`${state.day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })
    : 'this week';

  return (
    <div className="card p-5 mb-6 border border-[rgba(124,92,252,0.15)]">
      <p className="text-xs font-bold uppercase tracking-wider text-brand-purple mb-1">From your Monday Brief</p>
      <h2 className="text-lg font-extrabold text-brand-dark mb-4">3 ideas for {dayLabel}</h2>
      <div className="space-y-3">
        {ideas.map(idea => (
          <div key={idea.id} className="rounded-xl bg-[rgba(124,92,252,0.04)] p-4">
            <p className="text-sm font-bold text-brand-dark">{idea.title}</p>
            <p className="text-sm text-brand-muted mt-1">{idea.summary}</p>
            <div className="flex items-center justify-between gap-3 mt-3">
              <span className="text-xs text-brand-muted">{idea.source}</span>
              <a href={`/create?topic=${encodeURIComponent(`My take on: ${idea.title}`)}`} className="btn-primary text-xs !py-2 !px-4 flex-shrink-0">Draft this</a>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function CalendarPage() {
  const [tab, setTab] = useState<CalTab>(() => {
    if (typeof window === 'undefined') return 'posts';
    const p = new URLSearchParams(window.location.search).get('tab');
    return p === 'calendar' ? 'calendar' : 'posts';
  });
  const [userId, setUserId] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (!data.user) { window.location.href = '/login'; return; }
      setUserId(data.user.id);
    });
  }, []);

  return (
    <AppShell mobileTitle="Calendar">
      <div className="min-h-screen gradient-bg-page pb-20 md:pb-0">
        {/* Top bar */}
        <div className="sticky top-0 z-30 bg-white/80 backdrop-blur-xl border-b border-[rgba(124,92,252,0.06)] px-5 md:px-8 h-14 md:h-[72px] flex items-center justify-between gap-3">
          <div className="flex gap-1 p-1 bg-[rgba(124,92,252,0.04)] rounded-xl">
            {([
              { id: 'posts',    label: 'All Posts' },
              { id: 'calendar', label: 'Calendar' },
            ] as { id: CalTab; label: string }[]).map(t => (
              <button key={t.id} onClick={() => setTab(t.id)}
                className={`text-sm font-semibold px-4 py-1.5 rounded-lg transition-all ${
                  tab === t.id ? 'bg-white text-brand-dark shadow-sm' : 'text-brand-muted hover:text-brand-dark'
                }`}>
                {t.label}
              </button>
            ))}
          </div>
          <a href="/create" className="btn-primary text-sm !py-2 !px-5">New Post</a>
        </div>

        <div className={`mx-auto px-5 md:px-8 py-6 md:py-10 ${tab === 'posts' ? 'max-w-3xl' : 'max-w-5xl'}`}>
          {/* Section title */}
          <div className="mb-6">
            <h1 className="text-xl md:text-2xl font-extrabold text-brand-dark">
              {tab === 'posts' ? <>Content <span className="gradient-text">History</span></> : 'Approval Calendar'}
            </h1>
            <p className="text-sm text-brand-muted mt-0.5">
              {tab === 'posts'
                ? 'All your AI-generated content in one place.'
                : 'Review, edit and approve your posts. Approved posts publish automatically.'}
            </p>
          </div>

          {!userId ? (
            <div className="space-y-4">{[1, 2, 3].map(i => <div key={i} className="skeleton h-32 w-full" />)}</div>
          ) : (
            <>
              {tab === 'calendar' && <BriefDayIdeas />}
              {tab === 'posts'    && <AllPostsTab userId={userId} />}
              {tab === 'calendar' && <ApprovalCalendar userId={userId} />}
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}

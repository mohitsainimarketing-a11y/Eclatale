import React, { useEffect, useState, useCallback } from 'react';
import { supabase } from '../lib/supabaseClient';
import Sidebar, { MobileHeader } from '../components/Sidebar';
import { useSidebar } from '../contexts/SidebarContext';
import { apiFetch } from '../lib/apiFetch';
import PhaseNav from './create/PhaseNav';
import Phase0Picker from './create/Phase0Picker';
import Phase1Angles from './create/Phase1Angles';
import Phase2Editor from './create/Phase2Editor';
import Phase3Publish from './create/Phase3Publish';
import { Angle, Source, PostLength, ResearchBrief } from './create/types';
import { consumePendingDemo } from '../lib/pendingDemo';
import { trackEvent } from '../lib/analytics';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:3001').trim();

const LAST_ANGLE_STORAGE_KEY = 'eclatale_create_last_angle';
const LENGTH_STORAGE_KEY = 'eclatale_create_length';
const PHASE_SESSION_KEY = 'eclatale_create_phase';
const CUSTOM_INPUT_SESSION_KEY = 'eclatale_create_custom_input';
const CONTENT_SESSION_KEY = 'eclatale_create_content';
const SPARK_SESSION_KEY = 'eclatale_create_spark';
type Phase = 0 | 1 | 2 | 3;

// The topic line sent to the model. A placeholder like "repurposed content"
// makes the model write about repurposing itself, so derive it from the source.
function repurposeTopic(spark: string): string {
  const flat = spark.replace(/\s+/g, ' ').trim();
  return flat.length > 120 ? `${flat.slice(0, 120)}...` : flat;
}

function clearHandoffParams() {
  try { window.history.replaceState({ createPhase: 0 }, '', window.location.pathname); } catch {}
}

export default function CreatePost() {
  const { sidebarWidth, breakpoint } = useSidebar();

  // Read userId from Supabase's localStorage cache synchronously so Phase 0
  // renders immediately without waiting for a network getUser() call.
  const [userId, setUserId] = useState<string | null>(() => {
    try {
      const raw = localStorage.getItem('sb-suacpplgbqhupktlmhrt-auth-token');
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed?.user?.id || null;
    } catch { return null; }
  });
  const [userRole, setUserRole] = useState('');
  const [userDomain, setUserDomain] = useState('');
  const [preferredTone, setPreferredTone] = useState('professional');
  const [userName, setUserName] = useState('');
  const [userInitials, setUserInitials] = useState('Y');
  const [userAvatar, setUserAvatar] = useState('');

  const [currentPhase, setCurrentPhase] = useState<Phase>(0);

  // Angle picker state
  const [angles, setAngles] = useState<Angle[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [anglesLoading, setAnglesLoading] = useState(true);
  const [anglesError, setAnglesError] = useState('');
  const [anglesUpdatedAt, setAnglesUpdatedAt] = useState<string | null>(null);
  const [selectedAngle, setSelectedAngle] = useState<Angle | null>(null);
  const [customInput, setCustomInput] = useState('');

  // Editor state (populated by Phase 1 handoff or ?postId= edit-mode)
  const [postId, setPostId] = useState<string | null>(null);
  const [initialContent, setInitialContent] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [preloadedSpark, setPreloadedSpark] = useState('');
  const [preloadedResearchBrief, setPreloadedResearchBrief] = useState<ResearchBrief | null>(null);
  // Style the visitor picked on the homepage demo chip, carried through signup.
  const [presetStyleId, setPresetStyleId] = useState('');
  const [selectedLength, setSelectedLength] = useState<PostLength>(() => {
    try { return (localStorage.getItem(LENGTH_STORAGE_KEY) as PostLength) || 'short'; } catch { return 'short'; }
  });

  // Angles load in the background on every entry path. They must not steal the
  // selection from a user-supplied topic, or Regenerate writes about the angle.
  const customInputRef = React.useRef('');
  useEffect(() => { customInputRef.current = customInput; }, [customInput]);

  // Publish handoff (Phase 3)
  const [publishedPostUrn, setPublishedPostUrn] = useState('');
  const [openRepurpose] = useState(() => new URLSearchParams(window.location.search).get('mode') === 'repurpose');

  const fetchAngles = useCallback(async (uid: string, forceRefresh: boolean) => {
    setAnglesLoading(true);
    setAnglesError('');
    try {
      const res = await apiFetch(`${API_URL}/api/create/angles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ userId: uid, refresh: forceRefresh }),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setAngles(data.angles || []);
      setSources(data.sources || []);
      setAnglesUpdatedAt(data.generatedAt || new Date().toISOString());

      if (!customInputRef.current.trim()) {
        const lastAngleId = localStorage.getItem(LAST_ANGLE_STORAGE_KEY);
        const restored = (data.angles || []).find((a: Angle) => a.id === lastAngleId);
        setSelectedAngle(restored || (data.angles || [])[0] || null);
      }
    } catch (e: any) {
      setAnglesError(e.message || "Couldn't load angles. Try refreshing.");
    }
    setAnglesLoading(false);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // ?draft= comes from Monday Brief email buttons; same as ?postId=.
    const editPostId = params.get('postId') || params.get('draft');

    supabase.auth.getUser().then(async ({ data }) => {
      const u = data.user;
      if (!u) { window.location.href = '/login'; return; }
      setUserId(u.id);

      const { data: profile } = await supabase
        .from('profiles')
        .select('role, domain, default_tone, first_name, last_name, profile_photo_url')
        .eq('id', u.id)
        .single();
      if (profile?.role) setUserRole(profile.role);
      if (profile?.domain) setUserDomain(profile.domain);
      if (profile?.default_tone) setPreferredTone(profile.default_tone);
      const fn = (profile?.first_name || '').trim();
      const ln = (profile?.last_name || '').trim();
      const name = [fn, ln].filter(Boolean).join(' ') || (u.email?.split('@')[0] || 'You');
      setUserName(name);
      setUserInitials(fn && ln ? (fn[0] + ln[0]).toUpperCase() : name.substring(0, 2).toUpperCase());
      if (profile?.profile_photo_url) setUserAvatar(profile.profile_photo_url);

      if (editPostId) {
        setEditMode(true);
        const { data: post } = await supabase
          .from('posts')
          .select('id, content')
          .eq('id', editPostId)
          .eq('user_id', u.id)
          .single();
        if (post) {
          setPostId(post.id);
          setInitialContent(post.content || '');
          setCurrentPhase(2);
        }
        setAnglesLoading(false);
        return;
      }

      // Homepage demo handoff: they picked this topic before signing up, so
      // drop them straight into the editor on it rather than making them
      // re-pick. Phase 2 generates from customTopic on mount.
      const pending = consumePendingDemo();
      if (pending) {
        customInputRef.current = pending.topic;
        setCustomInput(pending.topic);
        setPresetStyleId(pending.style);
        setSelectedAngle(null);
        setCurrentPhase(2);
        setAnglesLoading(false);
        // Still warm the angles cache so "back" lands on a populated Phase 1.
        fetchAngles(u.id, false);
        return;
      }

      // Repurpose handoff from Ideas page (RepurposeDrawer or MyIdeasTab).
      try {
        const raw = sessionStorage.getItem('eclatale_repurpose');
        if (raw) {
          sessionStorage.removeItem('eclatale_repurpose');
          const parsed = JSON.parse(raw);
          const spark = String(parsed.url || parsed.topic || '').trim();
          if (spark) {
            const topic = repurposeTopic(String(parsed.topic || '')) || repurposeTopic(spark);
            setPreloadedSpark(spark);
            customInputRef.current = topic;
            setCustomInput(topic);
            setSelectedAngle(null);
            sessionStorage.setItem(CUSTOM_INPUT_SESSION_KEY, topic);
            sessionStorage.setItem(SPARK_SESSION_KEY, spark);
            sessionStorage.removeItem(CONTENT_SESSION_KEY);
            goToPhase(2);
            fetchAngles(u.id, false);
            setAnglesLoading(false);
            return;
          }
        }
      } catch {}

      // ?topic= URL param from Ideas page "Content Idea" and Intel topic links.
      // URLSearchParams already decodes, and decoding twice throws on a literal "%".
      const topic = (params.get('topic') || '').trim();
      if (topic) {
        clearHandoffParams();
        customInputRef.current = topic;
        setCustomInput(topic);
        setSelectedAngle(null);
        try {
          sessionStorage.setItem(CUSTOM_INPUT_SESSION_KEY, topic);
          sessionStorage.removeItem(SPARK_SESSION_KEY);
          sessionStorage.removeItem(CONTENT_SESSION_KEY);
        } catch {}
        goToPhase(2);
        fetchAngles(u.id, false);
        setAnglesLoading(false);
        return;
      }
      if (params.get('mode')) clearHandoffParams();

      // Background-fetch angles so Phase 1 is ready when user arrives
      fetchAngles(u.id, false);

      // Restore phase from session (survives refresh, not new tab)
      try {
        const saved = sessionStorage.getItem(PHASE_SESSION_KEY);
        const savedTopic = sessionStorage.getItem(CUSTOM_INPUT_SESSION_KEY) || '';
        if (saved === '1') {
          setCurrentPhase(1);
        } else if (saved === '2') {
          if (savedTopic) { customInputRef.current = savedTopic; setCustomInput(savedTopic); }
          const savedSpark = sessionStorage.getItem(SPARK_SESSION_KEY) || '';
          if (savedSpark) setPreloadedSpark(savedSpark);
          setSelectedAngle(null);
          // Restore saved content so Phase2Editor doesn't call the API again on refresh
          const savedContent = sessionStorage.getItem(CONTENT_SESSION_KEY) || '';
          if (savedContent) setInitialContent(savedContent);
          setCurrentPhase(2);
        }
      } catch {}
    });
  }, [fetchAngles]);

  // Known LinkedIn connection state, for the "connect once" nudge on the starting screen.
  const [linkedinConnected, setLinkedinConnected] = useState<boolean | null>(null);
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    apiFetch(`${API_URL}/api/linkedin/status?userId=${encodeURIComponent(userId)}`)
      .then(r => r.json())
      .then(d => { if (!cancelled) setLinkedinConnected(!!d.connected && !d.expired); })
      .catch(() => { /* unknown: show no nudge */ });
    return () => { cancelled = true; };
  }, [userId]);

  const goToPhase = (phase: Phase) => {
    try { sessionStorage.setItem(PHASE_SESSION_KEY, String(phase)); } catch {}
    window.history.pushState({ createPhase: phase }, '');
    setCurrentPhase(phase);
  };

  // Seed the initial history entry so the first browser back exits /create.
  useEffect(() => {
    window.history.replaceState({ createPhase: 0 }, '');
  }, []);

  // Handle browser back/forward within the create flow.
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const phase = e.state?.createPhase;
      if (typeof phase === 'number' && phase >= 0 && phase <= 3) {
        setCurrentPhase(phase as Phase);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const handleSelectAngle = (angle: Angle) => {
    setSelectedAngle(angle);
    setCustomInput('');
    try { localStorage.setItem(LAST_ANGLE_STORAGE_KEY, angle.id); } catch {}
  };

  const handleCustomInputChange = (v: string) => {
    setCustomInput(v);
    if (v) setSelectedAngle(null);
  };

  const handleRefreshAngles = async () => {
    if (!userId) return;
    await fetchAngles(userId, true);
  };

  const canContinue = !!(selectedAngle || customInput.trim());

  // Every fresh draft starts here so a refresh never resurrects the previous post.
  const seedNewDraft = (topic: string, spark: string) => {
    setEditMode(false);
    setPostId(null);
    setInitialContent('');
    setPreloadedSpark(spark);
    try {
      sessionStorage.setItem(CUSTOM_INPUT_SESSION_KEY, topic);
      if (spark) sessionStorage.setItem(SPARK_SESSION_KEY, spark);
      else sessionStorage.removeItem(SPARK_SESSION_KEY);
      sessionStorage.removeItem(CONTENT_SESSION_KEY);
    } catch {}
  };

  const handleContinueToPhase2 = () => {
    if (!canContinue) return;
    setPreloadedResearchBrief(null);
    seedNewDraft(customInput.trim() || selectedAngle?.hook || '', '');
    goToPhase(2);
  };

  const handleLengthChange = (l: PostLength) => {
    setSelectedLength(l);
    try { localStorage.setItem(LENGTH_STORAGE_KEY, l); } catch {}
  };

  const handleBackToAngles = () => goToPhase(1);
  const handleBackToPicker = () => goToPhase(0);
  // Only the angle picker hands off with a selected angle; every other entry point starts at Phase 0.
  const handleBackFromEditor = () => goToPhase(selectedAngle ? 1 : 0);

  const handlePublished = (id: string, urn: string) => {
    trackEvent('post_published');
    setPostId(id);
    setPublishedPostUrn(urn);
    try { sessionStorage.removeItem(PHASE_SESSION_KEY); } catch {}
    goToPhase(3);
  };

  const handleDraftTomorrow = (angle: Angle) => {
    setSelectedAngle(angle);
    setCustomInput('');
    try { localStorage.setItem(LAST_ANGLE_STORAGE_KEY, angle.id); } catch {}
    setEditMode(false);
    setPostId(null);
    setInitialContent('');
    setPublishedPostUrn('');
    goToPhase(1);
  };

  const handleMaybeLater = () => { window.location.href = '/dashboard'; };

  // Phase 0 handlers
  const handleGoIdeas = () => {
    setCustomInput('');
    customInputRef.current = '';
    setSelectedAngle(prev => prev || angles[0] || null);
    goToPhase(1);
  };

  const handleGoTrending = (topic: string) => {
    if (topic) {
      setCustomInput(topic);
      setSelectedAngle(null);
    }
    goToPhase(1);
  };

  const handleGoRepurpose = (spark: string) => {
    const topic = repurposeTopic(spark);
    setCustomInput(topic);
    setSelectedAngle(null);
    setPreloadedResearchBrief(null);
    seedNewDraft(topic, spark);
    goToPhase(2);
  };

  const handleGoIdea = (ideaAngles: Angle[], ideaSources: Source[]) => {
    if (ideaAngles.length > 0) {
      setAngles(ideaAngles);
      setSources(ideaSources);
      setAnglesUpdatedAt(new Date().toISOString());
      setSelectedAngle(ideaAngles[0]);
      setCustomInput('');
    }
    goToPhase(1);
  };

  const handleGoDirectIdea = (topic: string, length: PostLength) => {
    setCustomInput(topic);
    setSelectedAngle(null);
    handleLengthChange(length);
    setPreloadedResearchBrief(null);
    seedNewDraft(topic, '');
    goToPhase(2);
  };

  const handleGoWithResearch = (topic: string, brief: ResearchBrief, length: PostLength) => {
    setCustomInput(topic);
    setSelectedAngle(null);
    handleLengthChange(length);
    setPreloadedResearchBrief(brief);
    seedNewDraft(topic, brief.briefText);
    goToPhase(2);
  };

  const voiceLabel = `${preferredTone.charAt(0).toUpperCase()}${preferredTone.slice(1)}${userDomain ? ' · ' + userDomain : ''}`;
  const contentOffset = breakpoint === 'mobile' ? 0 : sidebarWidth;

  return (
    <div className="h-app-shell flex flex-col" style={{ marginLeft: contentOffset, background: '#F4F0FF', transition: 'margin-left 0.2s ease' }}>
      <Sidebar />
      <MobileHeader title="Create" />
      {currentPhase > 0 && !editMode && (
        <div className="hidden md:block bg-white border-b border-[rgba(124,92,252,0.06)] px-4 py-1.5">
          <button
            onClick={currentPhase === 2 ? handleBackFromEditor : handleBackToPicker}
            className="text-[12px] font-semibold text-brand-muted hover:text-brand-purple transition-colors flex items-center gap-1"
          >
            {currentPhase === 2 && selectedAngle ? '← Back to angles' : '← Change starting point'}
          </button>
        </div>
      )}
      <PhaseNav currentPhase={currentPhase} />
      <div className="flex-1 min-h-0 flex flex-col">
        {currentPhase === 0 && userId && (
          <Phase0Picker
            userId={userId}
            firstName={userName}
            voiceLabel={voiceLabel}
            onGoIdeas={handleGoIdeas}
            onGoTrending={handleGoTrending}
            onGoRepurpose={handleGoRepurpose}
            onGoIdea={handleGoIdea}
            onGoDirectIdea={handleGoDirectIdea}
            onGoWithResearch={handleGoWithResearch}
            initialRepurposeOpen={openRepurpose}
            linkedinConnected={linkedinConnected}
          />
        )}
        {currentPhase === 1 && (
          <Phase1Angles
            userId={userId || ''}
            userRole={userRole}
            userDomain={userDomain}
            angles={angles}
            sources={sources}
            loading={anglesLoading}
            error={anglesError}
            updatedAt={anglesUpdatedAt}
            selectedAngleId={selectedAngle?.id || null}
            onSelectAngle={handleSelectAngle}
            onRefresh={handleRefreshAngles}
            customInput={customInput}
            onCustomInputChange={handleCustomInputChange}
            voiceLabel={voiceLabel}
            onContinue={handleContinueToPhase2}
            canContinue={canContinue}
          />
        )}
        {currentPhase === 2 && userId && (
          <Phase2Editor
            userId={userId}
            userName={userName}
            userInitials={userInitials}
            userRole={userRole}
            userDomain={userDomain}
            userAvatar={userAvatar}
            angle={editMode ? null : selectedAngle}
            customTopic={editMode ? '' : customInput}
            sources={sources}
            editMode={editMode}
            initialPostId={postId}
            initialContent={initialContent}
            selectedLength={selectedLength}
            onLengthChange={handleLengthChange}
            onBack={handleBackFromEditor}
            onPublished={handlePublished}
            preloadedSpark={preloadedSpark || undefined}
            preloadedResearchBrief={preloadedResearchBrief || undefined}
            presetStyleId={presetStyleId || undefined}
          />
        )}
        {currentPhase === 3 && userId && (
          <Phase3Publish
            userId={userId}
            publishedPostUrn={publishedPostUrn}
            linkedinConnected
            angles={angles}
            selectedAngle={selectedAngle}
            onDraftTomorrow={handleDraftTomorrow}
            onMaybeLater={handleMaybeLater}
            onWriteAnother={handleBackToPicker}
          />
        )}
      </div>
    </div>
  );
}

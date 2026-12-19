// No imports on purpose: the admin screens and the review harness load this file directly.
/** Plain names (and a short help line for the limits) shown in the editor and in its warnings. One place, so they never drift apart. */
export const PLAN_KEY_INFO: Record<string, { label: string; help?: string }> = {
  postsPerWeek: { label: 'Posts per week', help: 'Resets every Monday. Empty means unlimited.' },
  aiGenerationsPerDay: { label: 'AI generations per 24 hours', help: 'Counts writing and repurposing a post over a rolling 24 hours. Empty means no cap.' },
  imageTemplates: { label: 'AI images per 24 hours', help: 'AI images over a rolling 24 hours. A carousel uses several. Empty means no cap.' },
  contentHistoryLimit: { label: 'Content history (posts kept visible)', help: 'How many past posts stay visible. Empty means all of them.' },
  contentGeneration: { label: 'Content generation' }, guidedCreation: { label: 'Guided creation' }, repurposeContent: { label: 'Repurpose content' },
  personaLearning: { label: 'Voice learning' }, semanticAnalysis: { label: 'Semantic analysis' }, authenticityScore: { label: 'Authenticity score' },
  supportingReferences: { label: 'Supporting references' }, visualCreator: { label: 'Visual creator' }, competitorIntelligence: { label: 'Competitor intelligence' },
  profileOptimizer: { label: 'Profile optimizer' }, voiceMatchScore: { label: 'Voice match score' }, bestTimeToPost: { label: 'Best time to post' },
  weeklyDigest: { label: 'Weekly digest' }, schedulePost: { label: 'Schedule posts' }, writingInsights: { label: 'Writing insights' },
  analyticsPage: { label: 'Analytics page' }, linkedinPublishing: { label: 'LinkedIn publishing' },
};
export const labelOf = (key: string) => PLAN_KEY_INFO[key]?.label || key;

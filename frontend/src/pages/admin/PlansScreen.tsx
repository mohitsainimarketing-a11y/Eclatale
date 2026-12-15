import React from 'react';
import { useAdminList } from './useAdminList';
import { State, Table, Td, Th } from './ui';

const LABEL: Record<string, string> = {
  postsPerWeek: 'Posts per week', contentGeneration: 'Content generation', guidedCreation: 'Guided creation', repurposeContent: 'Repurpose content', personaLearning: 'Voice learning',
  semanticAnalysis: 'Semantic analysis', authenticityScore: 'Authenticity score', supportingReferences: 'Supporting references', visualCreator: 'Visual creator',
  competitorIntelligence: 'Competitor intelligence', profileOptimizer: 'Profile optimizer', voiceMatchScore: 'Voice match score', bestTimeToPost: 'Best time to post',
  weeklyDigest: 'Weekly digest', schedulePost: 'Schedule posts', contentHistoryLimit: 'Content history', writingInsights: 'Writing insights', analyticsPage: 'Analytics page', linkedinPublishing: 'LinkedIn publishing',
};
const show = (v: any) => v === null ? 'Unlimited' : v === true ? 'Yes' : v === false ? 'No' : String(v);

export default function PlansScreen() {
  const { data, loading, error, reload } = useAdminList<any>('plans-view', {});
  const plans: any[] = data?.plans || [];
  return (
    <div>
      <State loading={loading && !data} error={error} empty={false} onRetry={reload} />
      {plans.length > 0 && (<>
        <Table><thead><tr><Th>What is included</Th>{plans.map(p => <Th key={p.tier}>{p.tier} ({p.users} people, ${p.priceUsdMonthly} a month)</Th>)}</tr></thead>
          <tbody>{Object.keys(plans[0].gates).map(k => <tr key={k}><Td>{LABEL[k] || k}</Td>{plans.map(p => <Td key={p.tier} className={p.gates[k] === false ? 'text-brand-muted' : ''}>{show(p.gates[k])}</Td>)}</tr>)}</tbody></Table>
        <p className="text-xs text-brand-muted mt-3">{data.note}</p></>)}
    </div>
  );
}

import React from 'react';
import { lazyRoute, PreloadableComponent } from '../../lib/lazyRoute';
import { useParams, Navigate } from 'react-router-dom';
import Seo from '../../components/Seo';
import ToolShell from './ToolShell';
import { getTool } from './config';

const TOOL_FALLBACK = <div className="min-h-[240px]" />;
const HookGenerator = lazyRoute(() => import('./HookGenerator'), TOOL_FALLBACK);
const PostGenerator = lazyRoute(() => import('./PostGenerator'), TOOL_FALLBACK);
const HeadlineAnalyzer = lazyRoute(() => import('./HeadlineAnalyzer'), TOOL_FALLBACK);
const ViralScoreChecker = lazyRoute(() => import('./ViralScoreChecker'), TOOL_FALLBACK);
const EngagementCalculator = lazyRoute(() => import('./EngagementCalculator'), TOOL_FALLBACK);
const ReadabilityChecker = lazyRoute(() => import('./ReadabilityChecker'), TOOL_FALLBACK);
const AboutGenerator = lazyRoute(() => import('./AboutGenerator'), TOOL_FALLBACK);
const CtaGenerator = lazyRoute(() => import('./CtaGenerator'), TOOL_FALLBACK);
const PostLengthAnalyzer = lazyRoute(() => import('./PostLengthAnalyzer'), TOOL_FALLBACK);
const LinkedInPostAnalyzer = lazyRoute(() => import('./LinkedInPostAnalyzer'), TOOL_FALLBACK);
const CommentGenerator = lazyRoute(() => import('./CommentGenerator'), TOOL_FALLBACK);
const LinkedInDMWriter = lazyRoute(() => import('./LinkedInDMWriter'), TOOL_FALLBACK);
const HashtagGenerator = lazyRoute(() => import('./HashtagGenerator'), TOOL_FALLBACK);
const ContentSeriesGenerator = lazyRoute(() => import('./ContentSeriesGenerator'), TOOL_FALLBACK);
const JobFitAnalyzer = lazyRoute(() => import('./JobFitAnalyzer'), TOOL_FALLBACK);
const GitHubToLinkedIn = lazyRoute(() => import('./GitHubToLinkedIn'), TOOL_FALLBACK);

const COMPONENTS: Record<string, PreloadableComponent<{}>> = {
  'hook-generator': HookGenerator,
  'post-generator': PostGenerator,
  'headline-analyzer': HeadlineAnalyzer,
  'viral-score': ViralScoreChecker,
  'engagement-calculator': EngagementCalculator,
  'readability-checker': ReadabilityChecker,
  'about-generator': AboutGenerator,
  'cta-generator': CtaGenerator,
  'post-length-analyzer': PostLengthAnalyzer,
  'linkedin-post-analyzer': LinkedInPostAnalyzer,
  'comment-generator': CommentGenerator,
  'linkedin-dm-writer': LinkedInDMWriter,
  'hashtag-generator': HashtagGenerator,
  'content-series-generator': ContentSeriesGenerator,
  'job-fit-analyzer': JobFitAnalyzer,
  'github-to-linkedin': GitHubToLinkedIn,
};

/** Loads one tool's code ahead of hydration (called from App's preloadRoute). */
export function preloadTool(slug: string): Promise<void> {
  return COMPONENTS[slug]?.preload() ?? Promise.resolve();
}

export default function ToolPage() {
  const { toolSlug } = useParams<{ toolSlug: string }>();
  const tool = toolSlug ? getTool(toolSlug) : undefined;
  const ToolComponent = toolSlug ? COMPONENTS[toolSlug] : undefined;

  if (!tool || !ToolComponent) return <Navigate to="/tools" replace />;

  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: tool.name,
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD', description: 'Free, no signup required' },
      description: tool.seoDescription,
      url: `https://eclatale.com/tools/${tool.slug}`,
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://eclatale.com' },
        { '@type': 'ListItem', position: 2, name: 'Free Tools', item: 'https://eclatale.com/tools' },
        { '@type': 'ListItem', position: 3, name: tool.name, item: `https://eclatale.com/tools/${tool.slug}` },
      ],
    },
  ];

  return (
    <>
      <Seo
        title={`${tool.name}: Free LinkedIn ${tool.name.replace('LinkedIn ', '')} | Eclatale`}
        description={tool.seoDescription}
        path={`/tools/${tool.slug}`}
        jsonLd={jsonLd}
      />
      <ToolShell tool={tool}>
        <ToolComponent />
      </ToolShell>
    </>
  );
}

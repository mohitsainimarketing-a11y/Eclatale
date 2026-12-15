import { SupabaseClient } from '@supabase/supabase-js';

/**
 * Official publisher RSS feeds, grouped by industry. RSS is the publisher's own
 * syndication channel: we read the headline, link, publisher name and the
 * short description the feed provides. We never fetch or parse article pages
 * and never touch LinkedIn. Users only ever see our own summary plus a link.
 */
export interface Feed { url: string; source: string; }

export const FEED_GROUPS: Record<string, Feed[]> = {
  marketing: [
    { url: 'https://martech.org/feed/', source: 'MarTech' },
    { url: 'https://www.marketingdive.com/feeds/news/', source: 'Marketing Dive' },
    { url: 'https://blog.google/products/ads-commerce/rss/', source: 'Google Ads & Commerce Blog' },
    { url: 'https://www.searchenginejournal.com/feed/', source: 'Search Engine Journal' },
    { url: 'https://www.socialmediatoday.com/feeds/news/', source: 'Social Media Today' },
    { url: 'https://www.adweek.com/feed/', source: 'Adweek' },
    { url: 'https://www.prdaily.com/feed/', source: 'PR Daily' },
  ],
  tech: [
    { url: 'https://techcrunch.com/feed/', source: 'TechCrunch' },
    { url: 'https://www.theverge.com/rss/index.xml', source: 'The Verge' },
    { url: 'https://feeds.arstechnica.com/arstechnica/index', source: 'Ars Technica' },
    { url: 'https://www.ciodive.com/feeds/news/', source: 'CIO Dive' },
    { url: 'https://www.cybersecuritydive.com/feeds/news/', source: 'Cybersecurity Dive' },
    { url: 'https://www.saastr.com/feed/', source: 'SaaStr' },
  ],
  finance: [
    { url: 'https://www.cfodive.com/feeds/news/', source: 'CFO Dive' },
    { url: 'https://www.bankingdive.com/feeds/news/', source: 'Banking Dive' },
    { url: 'https://www.paymentsdive.com/feeds/news/', source: 'Payments Dive' },
  ],
  health: [
    { url: 'https://www.healthcaredive.com/feeds/news/', source: 'Healthcare Dive' },
    { url: 'https://www.biopharmadive.com/feeds/news/', source: 'BioPharma Dive' },
    { url: 'https://www.medtechdive.com/feeds/news/', source: 'MedTech Dive' },
  ],
  education: [
    { url: 'https://www.k12dive.com/feeds/news/', source: 'K-12 Dive' },
    { url: 'https://www.highereddive.com/feeds/news/', source: 'Higher Ed Dive' },
    { url: 'https://www.edsurge.com/articles_rss', source: 'EdSurge' },
  ],
  people: [{ url: 'https://www.hrdive.com/feeds/news/', source: 'HR Dive' }],
  legal: [{ url: 'https://www.legaldive.com/feeds/news/', source: 'Legal Dive' }],
  commerce: [
    { url: 'https://www.retaildive.com/feeds/news/', source: 'Retail Dive' },
    { url: 'https://www.supplychaindive.com/feeds/news/', source: 'Supply Chain Dive' },
  ],
  property: [
    { url: 'https://www.constructiondive.com/feeds/news/', source: 'Construction Dive' },
    { url: 'https://www.housingwire.com/feed/', source: 'HousingWire' },
  ],
  design: [
    { url: 'https://www.designweek.co.uk/feed/', source: 'Design Week' },
    { url: 'https://www.creativebloq.com/feed', source: 'Creative Bloq' },
  ],
  media: [
    { url: 'https://www.hollywoodreporter.com/feed/', source: 'The Hollywood Reporter' },
    { url: 'https://www.gamesindustry.biz/feed', source: 'GamesIndustry.biz' },
  ],
  hospitality: [
    { url: 'https://www.hoteldive.com/feeds/news/', source: 'Hotel Dive' },
    { url: 'https://www.restaurantdive.com/feeds/news/', source: 'Restaurant Dive' },
    { url: 'https://www.fooddive.com/feeds/news/', source: 'Food Dive' },
  ],
  energy: [
    { url: 'https://www.utilitydive.com/feeds/news/', source: 'Utility Dive' },
    { url: 'https://www.canarymedia.com/rss', source: 'Canary Media' },
    { url: 'https://electrek.co/feed/', source: 'Electrek' },
  ],
  business: [
    { url: 'https://www.fastcompany.com/latest/rss', source: 'Fast Company' },
    { url: 'https://www.inc.com/rss/', source: 'Inc.' },
  ],
};

/** Brand Brain industry (profiles.domain) to feed group. Unknown industries get general business news. */
export function feedGroupFor(domain: string | null | undefined): string {
  const d = (domain || '').toLowerCase();
  const rules: [RegExp, string][] = [
    [/market|advertis|brand|social media|public relations|\bpr\b|content|seo|growth/, 'marketing'],
    [/health|medic|biotech|pharma|telemed|mental/, 'health'],
    [/financ|bank|fintech|invest|venture|equity|crypto|insur|wealth|account|payment/, 'finance'],
    [/educat|learning|training|k-12|edtech/, 'education'],
    [/human resources|talent|people|\bhr\b|employee|recruit/, 'people'],
    [/law|legal|intellectual property/, 'legal'],
    [/commerce|retail|consumer|sales|supply|logistic/, 'commerce'],
    [/real estate|property|construction|architect/, 'property'],
    [/design|creative|ux|fashion|interior/, 'design'],
    [/media|film|television|music|publishing|gaming|streaming|esports/, 'media'],
    [/food|beverage|hospitality|travel|tourism|restaurant/, 'hospitality'],
    [/energy|sustainab|renewable|electric vehicle|automotive|climate/, 'energy'],
    [/tech|software|saas|ai\b|artificial|cyber|cloud|blockchain|web3|internet|data|engineer/, 'tech'],
  ];
  for (const [re, group] of rules) if (re.test(d)) return group;
  return 'business';
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    // Many feeds escape their HTML, so tags only appear after decoding. Strip again,
    // and drop the "The post X appeared first on Y" footer WordPress feeds add.
    .replace(/<[^>]+>/g, ' ')
    .replace(/The post [\s\S]{0,300}? appeared first on [\s\S]{0,80}$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tag(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1]) : '';
}

export interface ParsedItem { title: string; url: string; snippet: string; publishedAt: Date; }

/** Minimal RSS 2.0 / Atom parser. Returns only items with a title, an http(s) link and a date. */
export function parseFeed(xml: string): ParsedItem[] {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  const items: ParsedItem[] = [];
  for (const b of blocks) {
    const title = tag(b, 'title');
    let url = tag(b, 'link');
    if (!/^https?:\/\//.test(url)) {
      const href = b.match(/<link[^>]*href="([^"]+)"/i);
      url = href ? href[1] : '';
    }
    const dateStr = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date');
    const publishedAt = new Date(dateStr);
    const snippet = (tag(b, 'description') || tag(b, 'summary') || '').slice(0, 600);
    if (title && /^https?:\/\//.test(url) && !isNaN(publishedAt.getTime())) items.push({ title, url, snippet, publishedAt });
  }
  return items;
}

/** Fetch every feed in a group and upsert the last 7 days of items. Returns how many items were stored. */
export async function refreshFeedGroup(supabase: SupabaseClient, group: string): Promise<number> {
  const feeds = FEED_GROUPS[group] || FEED_GROUPS.business;
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  let stored = 0;
  await Promise.all(feeds.map(async feed => {
    try {
      const res = await fetch(feed.url, {
        headers: { 'User-Agent': 'EclataleBrief/1.0 (+https://eclatale.com)', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return;
      const items = parseFeed(await res.text()).filter(i => i.publishedAt.getTime() >= weekAgo).slice(0, 25);
      if (!items.length) return;
      const rows = items.map(i => ({
        url: i.url, title: i.title.slice(0, 300), source_name: feed.source, feed_group: group,
        snippet: i.snippet, published_at: i.publishedAt.toISOString(),
      }));
      const { error } = await supabase.from('news_stories').upsert(rows, { onConflict: 'url', ignoreDuplicates: true });
      if (!error) stored += rows.length;
    } catch {
      // One slow or broken feed never blocks the rest.
    }
  }));
  return stored;
}

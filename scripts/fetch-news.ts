import { load as loadHtml } from 'cheerio';
/**
 * Daily news collection (brief §6.1).
 *   Google News RSS (en + kn) for every query in data/config/news-queries.yaml, plus publisher RSS feeds
 *   → canonicalise + dedupe → confidence score → topics
 *   ≥ publish threshold  → data/news/<yyyy>/<yyyy-mm>.json   (append-only)
 *   review..publish      → review/news-lowconfidence.json
 *   < review             → dropped (counted in the log)
 * Also runs rule-based project detection on every kept item → review/projects-candidates.json,
 * so newly announced works reach a reviewer the same morning.
 *
 * Flags: --dry-run  --publisher=<configured name>  --fixture=<local RSS XML>
 */
import { join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { z } from 'zod';
import { XMLParser } from 'fast-xml-parser';
import { DATA, listFiles, readJson, readYaml, writeJson, today, nowIst, toIst } from './lib/io.ts';
import { parseArgs } from './lib/args.ts';
import { politeFetch } from './lib/http.ts';
import { canonicalizeUrl, decodeGoogleNewsUrl, newsId, stripPublisherSuffix, isDuplicate, type Dedupable } from './lib/dedupe.ts';
import { scoreItem } from './lib/score.ts';
import { tagTopics } from './lib/topics.ts';
import { hasKannada } from './lib/kannada.ts';
import { detectProjectSignal, type KnownProject } from './lib/detect.ts';
import { appendReview } from './lib/review.ts';
import { logRun, info } from './lib/log.ts';
import { NewsQueries, SourcesConfig, TopicsConfig, NewsItem, type ReviewCandidate } from '../schema/index.ts';

type NewsItemT = ReturnType<typeof NewsItem.parse>;

/** Items matching this are never published automatically (see scripts/guard-automated.ts). */
export const ALLEGATION = /alleg|accus|corrupt|extort|scam|ಆರೋಪ|ಭ್ರಷ್ಟಾಚಾರ/i;

export interface RawItem { title: string; link: string; pubDate?: string; source?: string; sourceUrl?: string; description?: string; via: 'google_news' | 'publisher_rss' | 'publisher_sitemap' | 'publisher_api'; lang: 'en' | 'kn'; slugTitle?: boolean }

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text' });
const text = (v: unknown): string => (typeof v === 'string' ? v : v && typeof v === 'object' && '#text' in (v as object) ? String((v as Record<string, unknown>)['#text']) : v == null ? '' : String(v));

export function parseRss(xml: string, via: RawItem['via'], lang: RawItem['lang']): RawItem[] {
  const doc = parser.parse(xml);
  const rssItems = doc?.rss?.channel?.item;
  if (rssItems) {
    return (Array.isArray(rssItems) ? rssItems : [rssItems]).map((it: Record<string, unknown>) => ({
      title: text(it.title),
      link: text(it.link),
      pubDate: text(it.pubDate) || undefined,
      source: text(it.source) || undefined,
      sourceUrl: (it.source as Record<string, string> | undefined)?.['@_url'],
      description: text(it.description) || undefined,
      via,
      lang,
    }));
  }
  const atomEntries = doc?.feed?.entry ?? [];
  return (Array.isArray(atomEntries) ? atomEntries : [atomEntries]).map((it: Record<string, unknown>) => {
    const links = Array.isArray(it.link) ? it.link : it.link ? [it.link] : [];
    const alt = links.find((l: Record<string, unknown>) => l?.['@_rel'] === 'alternate') ?? links[0];
    const href = typeof alt === 'string' ? alt : (alt as Record<string, string> | undefined)?.['@_href'] ?? '';
    return {
      title: text(it.title),
      link: href,
      pubDate: text(it.published) || text(it.updated) || undefined,
      description: text(it.summary) || text(it.content) || undefined,
      via,
      lang,
    };
  });
}

const WordPressPost = z.object({
  link: z.string().url(),
  date_gmt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/),
  title: z.object({ rendered: z.string() }),
  excerpt: z.object({ rendered: z.string() }),
});

export function parseWordPressPosts(json: string, lang: RawItem['lang']): RawItem[] {
  const posts = z.array(z.unknown()).parse(JSON.parse(json));
  return posts.flatMap((entry) => {
    const post = WordPressPost.safeParse(entry);
    if (!post.success) return [];
    const { link, date_gmt, title, excerpt } = post.data;
    return [{ link, title: title.rendered, description: excerpt.rendered, pubDate: date_gmt + 'Z', via: 'publisher_api', lang }];
  });
}

/** Title from a URL slug, for sitemaps without <news:title>: ".../puttur-mla-ashok-rai-visits-x/123" → "puttur mla ashok rai visits x". */
export function titleFromSlug(u: string): string {
  try {
    const parts = new URL(u).pathname.split('/').filter((p) => /[a-z]-[a-z]/i.test(p));
    return decodeURIComponent(parts.at(-1) ?? '').replace(/-\d+$/, '').replace(/-/g, ' ').trim();
  } catch {
    return '';
  }
}

/** Google-News-format or plain <lastmod> sitemap → items newer than maxAgeDays. */
export function parseSitemap(xml: string, publisher: string, lang: RawItem['lang'], maxAgeDays: number, now = Date.now()): RawItem[] {
  const doc = parser.parse(xml);
  const urls = doc?.urlset?.url ?? [];
  const out: RawItem[] = [];
  for (const u of Array.isArray(urls) ? urls : [urls]) {
    const loc = text(u.loc);
    const news = u['news:news'] ?? {};
    const date = text(news['news:publication_date']) || text(u.lastmod);
    if (!loc || !date) continue;
    const ts = Date.parse(date);
    if (!Number.isFinite(ts) || now - ts > maxAgeDays * 86_400_000) continue;
    const newsTitle = text(news['news:title']);
    const title = newsTitle || titleFromSlug(loc);
    if (title) out.push({ title, link: loc, pubDate: date, source: publisher, via: 'publisher_sitemap', lang, slugTitle: !newsTitle });
  }
  return out;
}

/** Plain-text excerpt capped at 40 words, only from a publisher's own RSS description. */
export function excerptFrom(description: string | undefined): string | undefined {
  if (!description) return undefined;
  const plain = description.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&#8217;/g, "'").replace(/\s+/g, ' ').trim();
  if (!plain) return undefined;
  const words = plain.split(' ');
  return words.length <= 40 ? plain : words.slice(0, 38).join(' ') + ' …';
}

export function publisherFor(host: string, cfg: ReturnType<typeof SourcesConfig.parse>) {
  const h = host.replace(/^www\./, '');
  return cfg.publishers.find((p) => p.domains.some((d) => h === d || h.endsWith(`.${d}`)));
}

export interface Routed { published: NewsItemT[]; review: Array<{ item: NewsItemT; why: string }>; dropped: number; duplicates: number; slugTitledIds: Set<string> }

/** Pure core: raw RSS items → scored, deduped, routed. Exported for tests. */
export function routeItems(raw: RawItem[], existing: Dedupable[], cfgs: { q: ReturnType<typeof NewsQueries.parse>; s: ReturnType<typeof SourcesConfig.parse>; t: ReturnType<typeof TopicsConfig.parse> }, fetched: string): Routed {
  const seen = [...existing];
  const out: Routed = { published: [], review: [], dropped: 0, duplicates: 0, slugTitledIds: new Set() };
  for (const r of raw) {
    if (!r.title || !URL.canParse(r.link) || !r.link.startsWith('https://') || (r.sourceUrl && !URL.canParse(r.sourceUrl))) continue;
    const publisherHost = r.sourceUrl ? new URL(r.sourceUrl).host : new URL(r.link).host;
    const pub = publisherFor(publisherHost, cfgs.s);
    const publisher = r.source ?? pub?.name ?? publisherHost;
    const headline = loadHtml(r.title, {}, false).text().trim();
    const title = r.via === 'google_news' ? stripPublisherSuffix(headline, r.source) : headline;
    if (!title) continue;
    let canonical: string;
    try { canonical = canonicalizeUrl(decodeGoogleNewsUrl(r.link) ?? r.link); } catch { continue; }
    const id = newsId(canonical);
    const candidate = { id, canonical_url: canonical, title };
    if (isDuplicate(candidate, seen)) { out.duplicates++; continue; }
    const description = excerptFrom(r.description);
    // A publisher feed description can contain article text. Use it only for classification.
    const requiresReview = ALLEGATION.test(title + ' ' + (description ?? ''));
    const s = scoreItem(`${title} ${description ?? ''}`, cfgs.q, { localPublisher: pub?.local });
    if (s.drop || s.confidence < cfgs.q.thresholds.review) { out.dropped++; continue; }
    if (!r.pubDate || !Number.isFinite(Date.parse(r.pubDate))) { out.dropped++; continue; }
    const published = toIst(new Date(r.pubDate));
    const item = NewsItem.parse({ updated: fetched.slice(0, 10), verified_by: 'unreviewed',
      id, title, url: r.link, canonical_url: canonical, publisher,
      lang: hasKannada(title) ? 'kn' : 'en',
      published, fetched,
      topics: tagTopics(`${title} ${description ?? ''}`, cfgs.t.topics),
      sources: [{ url: r.link, publisher, title, published, accessed: fetched.slice(0, 10), kind: 'news' }],
      confidence: s.confidence, via: r.via,
    });
    seen.push(candidate);
    if (r.slugTitle) out.slugTitledIds.add(item.id);
    if (!requiresReview && s.confidence >= cfgs.q.thresholds.publish) out.published.push(item);
    else out.review.push({ item, why: requiresReview ? 'Check the editorial evidence rule for suspected allegations.' : s.reasons.join('; ') });
  }
  return out;
}

export function loadExistingNews(): NewsItemT[] {
  return listFiles(join(DATA, 'news'), /\.json$/).flatMap((f) => readJson<NewsItemT[]>(f));
}

export function loadProjects(): KnownProject[] {
  return listFiles(join(DATA, 'projects')).map((f) => readYaml<KnownProject>(f));
}

export function projectCandidates(items: NewsItemT[], projects: KnownProject[], accessed: string, foundBy: string): ReviewCandidate[] {
  const out: ReviewCandidate[] = [];
  for (const it of items) {
    const sig = detectProjectSignal(it, projects, accessed);
    if (!sig) continue;
    out.push({
      id: `${sig.kind}:${it.id}`, kind: sig.kind, found: nowIst(), found_by: foundBy,
      headline: it.title, why: sig.why,
      source: { url: it.canonical_url, publisher: it.publisher, title: it.title, published: it.published, accessed, kind: 'news' },
      suggested_yaml: sig.suggested_yaml, suggested_path: sig.suggested_path, status: 'unverified',
    });
  }
  return out;
}

async function fetchAll(q: ReturnType<typeof NewsQueries.parse>, s: ReturnType<typeof SourcesConfig.parse>): Promise<{ raw: RawItem[]; failed: number; totalFeeds: number; failedHosts: string[] }> {
  const raw: RawItem[] = [];
  let failed = 0;
  const failedHosts = new Set<string>();
  const urls: Array<[string, RawItem['via'], RawItem['lang'], string?]> = [];
  if (q.google_news_rss) for (const { q: query, langs } of q.queries) {
    for (const lang of langs) {
      // Google News returns 0 items for ceid=IN:kn; ceid=IN:en with hl=kn works for Kannada queries.
      const hl = lang === 'kn' ? 'hl=kn&gl=IN&ceid=IN:en' : 'hl=en-IN&gl=IN&ceid=IN:en';
      urls.push([`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&${hl}`, 'google_news', lang]);
    }
  }
  for (const p of s.publishers) {
    const lang = p.lang === 'kn' ? 'kn' : 'en';
    for (const feed of p.rss ?? []) urls.push([feed, 'publisher_rss', lang, p.name]);
    for (const sm of p.sitemaps ?? []) urls.push([sm, 'publisher_sitemap', lang, p.name]);
    for (const endpoint of p.wordpress_posts ?? []) urls.push([endpoint, 'publisher_api', lang, p.name]);
  }
  for (const [u, via, lang, pubName] of urls) {
    try {
      const accept = via === 'publisher_api' ? 'application/json' : 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8';
      const r = await politeFetch(u, { minIntervalMs: 1200, headers: { Accept: accept } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const body = await r.text();
      if (via === 'publisher_sitemap') raw.push(...parseSitemap(body, pubName!, lang, q.max_age_days));
      else if (via === 'publisher_api') raw.push(...parseWordPressPosts(body, lang));
      else raw.push(...parseRss(body, via, lang));
    } catch (e) {
      failed++;
      try { failedHosts.add(new URL(u).host); } catch { /* ignore */ }
      info(`feed failed ${u}: ${(e as Error).message}`);
    }
  }
  return { raw, failed, totalFeeds: urls.length, failedHosts: [...failedHosts] };
}

export async function main() {
  const args = parseArgs();
  const q = NewsQueries.parse(readYaml(join(DATA, 'config', 'news-queries.yaml')));
  const s = SourcesConfig.parse(readYaml(join(DATA, 'config', 'sources.yaml')));
  const publisher = args.values.get('publisher');
  if (publisher) {
    s.publishers = s.publishers.filter((p) => p.name.toLowerCase() === publisher.toLowerCase());
    if (!s.publishers.length) throw new Error(`Unknown publisher: ${publisher}`);
    q.google_news_rss = false;
  }
  const t = TopicsConfig.parse(readYaml(join(DATA, 'config', 'topics.yaml')));
  const fixture = args.values.get('fixture');
  const { raw, failed, totalFeeds, failedHosts } = fixture
    ? { raw: parseRss(readFileSync(fixture, 'utf8'), 'google_news', 'en'), failed: 0, totalFeeds: 1, failedHosts: [] }
    : await fetchAll(q, s);
  const existing = loadExistingNews();
  const routed = routeItems(raw, existing, { q, s, t }, nowIst());

  // Feed descriptions are used for classification. Publish only article metadata as excerpts
  // (and upgrade slug-derived titles from plain sitemaps using og:title / <title>).
  if (!fixture) {
    const keepPublished: NewsItemT[] = [];
    for (const item of routed.published) {
      if (item.via !== 'google_news' && publisherFor(new URL(item.url).host, s)) {
        try {
          const response = await politeFetch(item.url);
          if (response.ok && response.headers.get('content-type')?.includes('text/html')) {
            const $ = loadHtml(await response.text());
            if (routed.slugTitledIds.has(item.id)) {
              const metaTitle = $('meta[property="og:title"]').first().attr('content') || $('title').first().text();
              const clean = stripPublisherSuffix(metaTitle.replace(/\s+/g, ' ').trim(), item.publisher);
              if (clean) {
                item.title = clean;
                item.lang = hasKannada(clean) ? 'kn' : 'en';
                item.sources[0].title = clean;
              }
            }
            const excerpt = excerptFrom($('meta[name="description"]').first().attr('content'));
            if (excerpt && !ALLEGATION.test(excerpt)) item.excerpt = excerpt;
          }
        } catch (error) { info(`Metadata unavailable for ${item.url}: ${String(error)}`); }
      }
      if (ALLEGATION.test(`${item.title} ${item.excerpt ?? ''}`)) {
        routed.review.push({ item, why: 'Check the editorial evidence rule for suspected allegations.' });
      } else {
        keepPublished.push(item);
      }
    }
    routed.published = keepPublished;
  }
  // append-only monthly files
  const byMonth = new Map<string, NewsItemT[]>();
  for (const it of routed.published) {
    const ym = it.published.slice(0, 7);
    (byMonth.get(ym) ?? byMonth.set(ym, []).get(ym)!).push(it);
  }
  if (!args.dryRun) {
    for (const [ym, items] of byMonth) {
      const path = join(DATA, 'news', ym.slice(0, 4), `${ym}.json`);
      const prev = existsSync(path) ? readJson<NewsItemT[]>(path) : [];
      writeJson(path, [...prev, ...items].sort((a, b) => a.published.localeCompare(b.published)));
    }
  }
  const reviewNews: ReviewCandidate[] = routed.review.map(({ item, why }) => ({
    id: `news:${item.id}`, kind: 'news', found: item.fetched, found_by: 'fetch-news', headline: item.title,
    why: `confidence ${item.confidence}: ${why}`,
    source: { url: item.canonical_url, publisher: item.publisher, title: item.title, published: item.published, accessed: today(), kind: 'news' },
    suggested_yaml: JSON.stringify(item, null, 2), suggested_path: `data/news/${item.published.slice(0, 4)}/${item.published.slice(0, 7)}.json (append)`, status: 'unverified',
  }));
  const addedReview = appendReview('news', reviewNews, args.dryRun);
  const projCands = projectCandidates(routed.published, loadProjects(), today(), 'fetch-news');
  const addedProjects = appendReview('projects', projCands, args.dryRun);

  logRun('fetch-news', { dry_run: args.dryRun, feeds_total: totalFeeds, fetched: raw.length, feeds_failed: failed, failed_hosts: failedHosts, published: routed.published.length, review: addedReview, dropped: routed.dropped, duplicates: routed.duplicates, project_candidates: addedProjects });
  if (!fixture && raw.length === 0 && failed > 0) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });

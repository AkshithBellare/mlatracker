/**
 * Add hand-verified news items (via: "manual") to the append-only archive.
 * Usage: pnpm add:news --file=entries.json [--dry-run]
 * entries.json: [{ "url", "title", "publisher", "published": "YYYY-MM-DDTHH:MM:SS+05:30", "excerpt"? }]
 * The excerpt must be your own words or the publisher's meta description, max 40 words.
 */
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { DATA, readJson, readYaml, writeJson, nowIst } from './lib/io.ts';
import { parseArgs } from './lib/args.ts';
import { canonicalizeUrl, newsId, isDuplicate } from './lib/dedupe.ts';
import { tagTopics } from './lib/topics.ts';
import { hasKannada } from './lib/kannada.ts';
import { logRun } from './lib/log.ts';
import { loadExistingNews } from './fetch-news.ts';
import { NewsItem, TopicsConfig } from '../schema/index.ts';

const args = parseArgs();
const file = args.values.get('file');
if (!file) { console.error('--file=<entries.json> required'); process.exit(2); }
const entries = readJson<Array<{ url: string; title: string; publisher: string; published: string; excerpt?: string }>>(file);
const topics = TopicsConfig.parse(readYaml(join(DATA, 'config', 'topics.yaml'))).topics;
const seen = loadExistingNews();
const fetched = nowIst();
let added = 0, skipped = 0;
const byMonth = new Map<string, unknown[]>();
for (const e of entries) {
  const canonical_url = canonicalizeUrl(e.url);
  const item = NewsItem.parse({ updated: fetched.slice(0, 10), verified_by: 'unreviewed', id: newsId(canonical_url), title: e.title, url: e.url, canonical_url, publisher: e.publisher, lang: hasKannada(e.title) ? 'kn' : 'en', published: e.published, fetched, ...(e.excerpt ? { excerpt: e.excerpt } : {}), topics: tagTopics(`${e.title} ${e.excerpt ?? ''}`, topics), sources: [{ url: e.url, publisher: e.publisher, title: e.title, published: e.published, accessed: fetched.slice(0, 10), kind: 'news' }], confidence: 1, via: 'manual' });
  if (isDuplicate(item, seen)) { skipped++; continue; }
  seen.push(item);
  const ym = item.published.slice(0, 7);
  (byMonth.get(ym) ?? byMonth.set(ym, []).get(ym)!).push(item);
  added++;
}
if (!args.dryRun) for (const [ym, items] of byMonth) {
  const path = join(DATA, 'news', ym.slice(0, 4), `${ym}.json`);
  const prev = existsSync(path) ? readJson<Array<{ published: string }>>(path) : [];
  writeJson(path, [...prev, ...(items as Array<{ published: string }>)].sort((a, b) => a.published.localeCompare(b.published)));
}
logRun('add-news', { dry_run: args.dryRun, added, skipped });

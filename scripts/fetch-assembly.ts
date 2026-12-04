/**
 * Weekly (daily in session months) Karnataka Legislative Assembly check (brief §6.2).
 * KLA question lists, bulletins and debates can be PDFs in a
 * legacy Kannada font encoding (Nudi), which cannot be parsed reliably. So this is a "check and notify" job:
 * it lists every PDF linked from the KLA pages below, compares with data/state/assembly-seen.json, and writes
 * newly published documents to review/questions-candidates.json. The workflow opens an issue listing them.
 * A human reads them and adds sessions/questions by hand (docs/MANUAL_UPDATES.md).
 * Flags: --dry-run  --fixture=<html file>
 */
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import * as cheerio from 'cheerio';
import { DATA, REVIEW, writeAtomic, readJson, writeJson, nowIst, today } from './lib/io.ts';
import { parseArgs } from './lib/args.ts';
import { politeFetch, RobotsDisallowed } from './lib/http.ts';
import { appendReview } from './lib/review.ts';
import { logRun, info } from './lib/log.ts';
import { sha1 } from './lib/dedupe.ts';
import type { ReviewCandidate } from '../schema/index.ts';

export const KLA_PAGES = [
  'https://kla.kar.nic.in/assembly/assembly.htm',
  'https://kla.kar.nic.in/assembly/questions/presentqns.htm',
  'https://kla.kar.nic.in/assembly/answers/ans.htm',
  'https://kla.kar.nic.in/assembly/debates/presentdebates.htm',
  'https://kla.kar.nic.in/assembly/bulletin/bulletin.htm',
];
const STATE = join(DATA, 'state', 'assembly-seen.json');

export function extractPdfLinks(html: string, pageUrl: string): Array<{ url: string; label: string }> {
  const $ = cheerio.load(html);
  const out = new Map<string, string>();
  $('a[href]').each((_, a) => {
    const href = $(a).attr('href')!;
    if (!/\.pdf($|\?)/i.test(href)) return;
    try {
      const url = new URL(href, pageUrl).toString().replace(/^http:/, 'https:');
      out.set(url, $(a).text().replace(/\s+/g, ' ').trim() || url.split('/').pop()!);
    } catch { /* ignore bad href */ }
  });
  return [...out].map(([url, label]) => ({ url, label }));
}

export function classify(url: string): string {
  if (/session|lob\//i.test(url)) return 'session / list of business';
  if (/bulletin/i.test(url)) return 'bulletin';
  if (/qns|question|ballot/i.test(url)) return 'questions';
  if (/ans/i.test(url)) return 'answers';
  if (/debate/i.test(url)) return 'debates';
  return 'other';
}

async function main() {
  const args = parseArgs();
  const seen = new Set(readJson<string[]>(STATE, []));
  const firstRun = seen.size === 0;
  const fixture = args.values.get('fixture');
  const found: Array<{ url: string; label: string; page: string }> = [];
  let failed = 0;
  let blocked = 0;
  for (const page of fixture ? [KLA_PAGES[0]] : KLA_PAGES) {
    try {
      const html = fixture ? readFileSync(fixture, 'utf8') : await (async () => { const r = await politeFetch(page); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); })();
      for (const l of extractPdfLinks(html, page)) found.push({ ...l, page });
    } catch (e) { if (e instanceof RobotsDisallowed) blocked++; else failed++; info(`page failed ${page}: ${(e as Error).message}`); }
  }
  if (blocked) {
    const checklist = ['## Manual KLA review', '', 'Check the latest session bulletin, question lists, answers and proceedings for the Puttur MLA.', '', ...KLA_PAGES.map(url => '- <' + url + '>')].join('\n') + '\n';
    if (!args.dryRun) writeAtomic(join(REVIEW, 'assembly-manual.md'), checklist);
    console.log(checklist);
  }
  const fresh = found.filter((f) => !seen.has(f.url));
  // On the very first run everything is "new"; record it as the baseline instead of flooding the review queue.
  const candidates: ReviewCandidate[] = firstRun ? [] : fresh.map((f) => ({
    id: `kla:${sha1(f.url)}`, kind: 'question', found: nowIst(), found_by: 'fetch-assembly',
    headline: `New KLA document (${classify(f.url)}): ${f.label}`,
    why: `Newly linked from ${f.page}. Check for session dates, or questions/debates by the Puttur MLA (Ashok Kumar Rai, ಅಶೋಕ್ ಕುಮಾರ್ ರೈ).`,
    source: { url: f.url, publisher: 'Karnataka Legislative Assembly', title: f.label, accessed: today(), kind: 'assembly' },
    status: 'unverified',
  }));
  const added = appendReview('questions', candidates, args.dryRun);
  if (!args.dryRun && found.length) writeJson(STATE, [...new Set([...seen, ...found.map((f) => f.url)])].sort());
  logRun('fetch-assembly', { dry_run: args.dryRun, pdfs_linked: found.length, new_documents: fresh.length, baseline_run: firstRun, queued: added, pages_failed: failed, pages_blocked: blocked });
  if (failed === (fixture ? 1 : KLA_PAGES.length)) process.exit(1);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });

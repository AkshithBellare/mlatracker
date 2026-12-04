/**
 * Tenders (brief §6.3). The old portal eproc.karnataka.gov.in disallows all crawling in robots.txt, and the
 * current KPPP portal (kppp.karnataka.gov.in) is a JavaScript app with no public tender API or feed. So we do
 * NOT scrape it. Instead:
 *   - default run: prints the manual monthly checklist (the workflow turns it into a GitHub issue);
 *   - --import=<file.csv>: a human exports/copies search results for "Puttur" into a CSV
 *     (columns: tender_id,title,department,value_inr,published,url) and this turns matching rows into
 *     review/projects-candidates.json entries with suggested project YAML.
 */
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { parseArgs } from './lib/args.ts';
import { appendReview } from './lib/review.ts';
import { logRun } from './lib/log.ts';
import { nowIst, today } from './lib/io.ts';
import { sha1 } from './lib/dedupe.ts';
import { slugify, guessCategory } from './lib/detect.ts';
import type { ReviewCandidate } from '../schema/index.ts';

export const CHECKLIST = `## Monthly tender check: Puttur works
1. Open https://kppp.karnataka.gov.in → Tenders → search live and awarded tenders for **Puttur** (also **Uppinangady**, **Kadaba**).
2. For each work in the constituency, note: tender id, title, department, estimated value, publish date, link.
3. Save the rows as CSV (tender_id,title,department,value_inr,published,url) and run:
   \`pnpm fetch:tenders --import=tenders.csv\`
4. Review the candidate in the local queue or workflow PR; link tenders to existing projects (milestone stage: tendered) or add new projects.
Do not use scripts or bots on the portal; it is not automatable under our rules.`;

export function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((x) => x.trim()));
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

export function tenderCandidates(rows: Array<Record<string, string>>, accessed: string): ReviewCandidate[] {
  return rows.filter((r) => /puttur|uppinangad|kadaba|ಪುತ್ತೂರು/i.test(`${r.title} ${r.department}`) && /^https:\/\//.test(r.url)).map((r) => {
    const source = { url: r.url, publisher: 'Karnataka Public Procurement Portal', title: `${r.tender_id}: ${r.title}`, ...(r.published ? { published: r.published } : {}), accessed, kind: 'tender' as const };
    const draft = { slug: slugify(r.title), title: { en: `CHECK: ${r.title}` }, category: guessCategory(r.title), location: { name: 'CHECK: location' }, status: 'tendered', ...(Number(r.value_inr) ? { budget_inr: Number(r.value_inr), budget_basis: 'official_record' } : {}), funding: 'unknown', department: r.department || undefined, mla_role: 'other', milestones: [{ stage: 'tendered', ...(r.published ? { date: r.published } : {}), note: `Tender ${r.tender_id}`, basis: 'official_record', sources: [source] }], sources: [source], updated: accessed, verified_by: 'unreviewed' };
    return { id: `tender:${sha1(r.tender_id || r.url)}`, kind: 'tender' as const, found: nowIst(), found_by: 'fetch-tenders --import', headline: r.title, why: `Tender ${r.tender_id} mentions a constituency place. Link it to an existing project if one matches; tenders alone do not show the MLA's role.`, source, suggested_yaml: YAML.stringify(draft), suggested_path: `data/projects/${draft.slug}.yaml`, status: 'unverified' as const };
  });
}

function main() {
  const args = parseArgs();
  const file = args.values.get('import');
  if (!file) { console.log(CHECKLIST); logRun('fetch-tenders', { mode: 'manual-checklist' }); return; }
  const cands = tenderCandidates(parseCsv(readFileSync(file, 'utf8')), today());
  const added = appendReview('projects', cands, args.dryRun);
  logRun('fetch-tenders', { mode: 'import', dry_run: args.dryRun, matched: cands.length, queued: added });
}
if (import.meta.url === `file://${process.argv[1]}`) main();

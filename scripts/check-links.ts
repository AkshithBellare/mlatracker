/**
 * Weekly: HEAD (then GET) every source URL in data/. Dead links get link_status: dead (the frontend then shows
 * archived_url); live ones get link_status: ok. Writes review/dead-links.md for the workflow to open an issue.
 * A link counts as dead on 404/410; 401/403/429/5xx are "unknown" (bot-blocking), not dead.
 * Flags: --dry-run
 */
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { DATA, REVIEW, listFiles, writeAtomic, today, rel } from './lib/io.ts';
import { parseArgs } from './lib/args.ts';
import { politeFetch } from './lib/http.ts';
import { logRun } from './lib/log.ts';

export function verdict(status: number | 'error'): 'ok' | 'dead' | 'unknown' {
  if (status === 404 || status === 410) return 'dead';
  if (status !== 'error' && status >= 200 && status < 400) return 'ok';
  return 'unknown';
}

async function check(url: string): Promise<number | 'error'> {
  try {
    let r = await politeFetch(url, { method: 'HEAD', retries: 1, skipRobots: true });
    if ([403, 404, 405, 410].includes(r.status)) r = await politeFetch(url, { retries: 1, skipRobots: true });
    return r.status;
  } catch { return 'error'; }
}

async function main() {
  const args = parseArgs();
  const files = listFiles(DATA, /\.(ya?ml|json)$/).filter((f) => !f.includes(join('data', 'config')));
  const docs = files.map((f) => ({ f, doc: YAML.parseDocument(readFileSync(f, 'utf8')) }));
  const urls = new Set<string>();
  for (const { doc } of docs) YAML.visit(doc, { Map(_, n) { const u = n.get('url'); if (typeof u === 'string' && n.get('publisher') && n.get('accessed')) urls.add(u); } });
  const results = new Map<string, ReturnType<typeof verdict>>();
  for (const u of urls) results.set(u, verdict(await check(u)));
  const dead: Array<{ url: string; file: string; archived?: string }> = [];
  for (const { f, doc } of docs) {
    let changed = false;
    YAML.visit(doc, {
      Map(_, n) {
        const u = n.get('url');
        if (typeof u !== 'string' || !n.get('accessed') || !results.has(u)) return;
        const v = results.get(u)!;
        if (v === 'unknown') return;
        if (n.get('link_status') !== v) { n.set('link_status', v); changed = true; }
        if (n.get('link_checked') !== today()) { n.set('link_checked', today()); changed = true; }
        if (v === 'dead') dead.push({ url: u, file: rel(f), archived: n.get('archived_url') as string | undefined });
      },
    });
    if (changed && !args.dryRun) writeAtomic(f, f.endsWith('.json') ? JSON.stringify(doc.toJS(), null, 2) + '\n' : doc.toString({ lineWidth: 0 }));
  }
  const report = dead.length
    ? `## Dead source links (${today()})\n\n${dead.map((d) => `- ${d.url}\n  - in \`${d.file}\`\n  - ${d.archived ? `archive: ${d.archived}` : '**no archived copy: find a replacement source**'}`).join('\n')}\n`
    : '';
  if (!args.dryRun) writeAtomic(join(REVIEW, 'dead-links.md'), report);
  logRun('check-links', { dry_run: args.dryRun, checked: urls.size, ok: [...results.values()].filter((v) => v === 'ok').length, dead: [...results.values()].filter((v) => v === 'dead').length, unknown: [...results.values()].filter((v) => v === 'unknown').length });
}
if (import.meta.url === `file://${process.argv[1]}`) await main();

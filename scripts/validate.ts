/**
 * Validate data/ (brief §4). Fails (exit 1) when:
 *  - a record doesn't match its schema, or has no sources
 *  - a source URL isn't https
 *  - slugs / ids are duplicated
 *  - an Event has is_public !== true
 *  - a NewsItem excerpt is over 40 words
 *  - a Project/Promise status changed (vs. the git base) without a new source being added
 * Also checks review/ files against their schema.
 * Flags: --base=<git ref> (default: origin/main if it exists, else HEAD)
 *        --strict-review   also fail if a data file changed vs. base still has verified_by: unreviewed
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import YAML from 'yaml';
import { ROOT, REVIEW, listFiles, readJson, rel } from './lib/io.ts';
import { parseArgs } from './lib/args.ts';
import { loadAll, collectSources, type LoadError } from './lib/load.ts';
import { logRun } from './lib/log.ts';
import { ReviewFile } from '../schema/index.ts';

const git = (...a: string[]) => {
  try { return execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
};

export function wordCount(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

/** Status-change rule: if status differs from the base version, the new version must cite a URL the base didn't. */
export function statusChangeErrors(file: string, before: unknown, after: unknown): string[] {
  const b = before as { status?: string } | null;
  const a = after as { status?: string } | null;
  if (!b || !a || b.status === a.status) return [];
  const urls = (v: unknown) => new Set(collectSources(v).map((s) => s.source.url));
  const old = urls(b);
  const added = [...urls(a)].filter((u) => !old.has(u));
  return added.length ? [] : [`${file}: status changed ${b.status} → ${a.status} without a new source`];
}

export function runValidation(opts: { base?: string | null; strictReview?: boolean } = {}): LoadError[] {
  const { data, errors } = loadAll();
  const err = (file: string, message: string) => errors.push({ file, message });
  const fileOf = (x: unknown) => data.files.get(x) ?? '?';

  const records: unknown[] = [data.profile, data.office, ...data.elections, ...data.affidavits, ...data.projects, ...data.promises, ...data.events, ...data.facts,
    ...Object.values(data.record).flatMap<unknown>((r) => r.items)];
  for (const r of records) {
    if (!r) continue;
    for (const { source, at } of collectSources(r)) {
      if (!source.url.startsWith('https://')) err(fileOf(r), `${at}.url is not https: ${source.url}`);
      if (source.archived_url && !source.archived_url.startsWith('https://')) err(fileOf(r), `${at}.archived_url is not https`);
    }
  }
  const dup = (label: string, keys: Array<[string, unknown]>) => {
    const seen = new Map<string, unknown>();
    for (const [k, r] of keys) {
      if (seen.has(k)) err(fileOf(r), `duplicate ${label} "${k}" (also in ${fileOf(seen.get(k))})`);
      seen.set(k, r);
    }
  };
  dup('project slug', data.projects.map((p) => [p.slug, p]));
  dup('event slug', data.events.map((e) => [e.slug, e]));
  dup('promise id', data.promises.map((p) => [p.id, p]));
  dup('fact slug', data.facts.map((f) => [f.slug, f]));
  const newsIds = new Map<string, number>();
  for (const n of data.news) {
    newsIds.set(n.id, (newsIds.get(n.id) ?? 0) + 1);
    if (n.excerpt && wordCount(n.excerpt) > 40) err(fileOf(n), `news ${n.id} excerpt is ${wordCount(n.excerpt)} words (max 40)`);
  }
  for (const [id, c] of newsIds) if (c > 1) err('data/news', `duplicate news id ${id} (${c}×)`);
  for (const e of data.events) if ((e as { is_public: unknown }).is_public !== true) err(fileOf(e), 'is_public must be true');
  // cross references
  const slugs = new Set(data.projects.map((p) => p.slug));
  for (const p of data.promises) for (const s of p.related_projects ?? []) if (!slugs.has(s)) err(fileOf(p), `related_projects: unknown project "${s}"`);
  for (const e of data.events) for (const s of e.related_projects ?? []) if (!slugs.has(s)) err(fileOf(e), `related_projects: unknown project "${s}"`);

  // review queue files
  for (const f of listFiles(REVIEW, /\.json$/)) {
    const r = ReviewFile.safeParse(readJson(f));
    if (!r.success) for (const i of r.error.issues) err(rel(f), `${i.path.join('.')}: ${i.message}`);
  }

  // status-change rule + strict review, against a git base
  const base = opts.base === undefined ? (git('rev-parse', '--verify', '-q', 'origin/main') ? 'origin/main' : git('rev-parse', '--verify', '-q', 'HEAD') ? 'HEAD' : null) : opts.base;
  if (base) {
    for (const p of [...data.projects, ...data.promises]) {
      const f = fileOf(p);
      const old = git('show', `${base}:${f}`);
      if (old) for (const m of statusChangeErrors(f, YAML.parse(old), p)) err(f, m);
    }
    if (opts.strictReview) {
      const changed = (git('diff', '--name-only', base, '--', 'data') ?? '').split('\n').filter((f) => /\.ya?ml$/.test(f) && !f.includes('/config/'));
      const all = new Map([...data.files.entries()].map(([v, f]) => [f, v]));
      for (const f of changed) {
        const v = all.get(f) as { verified_by?: string } | undefined;
        if (v?.verified_by === 'unreviewed') err(f, 'verified_by is "unreviewed": a human must check this record and put their initials before merging');
      }
    }
  }
  return errors;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs();
  const errors = runValidation({ base: args.values.get('base'), strictReview: args.flags.has('strict-review') });
  for (const e of errors) console.error(`✗ ${e.file}: ${e.message}`);
  logRun('validate', { errors: errors.length });
  process.exit(errors.length ? 1 : 0);
}

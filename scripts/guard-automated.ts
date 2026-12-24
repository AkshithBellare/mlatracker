/**
 * Editorial gate for unattended commits. The scheduled workflows push to main without a human review,
 * so this compares the working tree with HEAD and fails unless every change under data/ is one a machine may make:
 *  - new news items at or above the publish threshold, without allegation wording
 *  - archive and link-check metadata on existing sources
 *  - collector state in data/state/
 * Projects, promises, events, facts and the Assembly record stay human-edited. Findings about them go to review/.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';
import { NewsQueries } from '../schema/index.ts';
import { ALLEGATION } from './fetch-news.ts';
import { DATA, ROOT, readYaml } from './lib/io.ts';
import { logRun } from './lib/log.ts';

const METADATA = new Set(['archived_url', 'link_status', 'link_checked']);

export function withoutMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutMetadata);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !METADATA.has(key)).map(([key, v]) => [key, withoutMetadata(v)]));
}

type Item = { id: string; title: string; excerpt?: string; confidence: number };

/** Reasons a changed file may not be committed unattended. before/after are parsed contents, null when absent. */
export function automatedChangeErrors(file: string, before: unknown, after: unknown, publishThreshold: number): string[] {
  if (file.startsWith('data/state/')) return [];
  if (after === null) return [`${file}: automation may not delete records`];
  if (/^data\/news\/\d{4}\/\d{4}-\d{2}\.json$/.test(file)) {
    const next = new Map((after as Item[]).map((item) => [item.id, item]));
    const errors: string[] = [];
    for (const old of (before ?? []) as Item[]) {
      const now = next.get(old.id);
      next.delete(old.id);
      if (!isDeepStrictEqual(withoutMetadata(now), withoutMetadata(old))) errors.push(`${file}: published item ${old.id} was changed or removed`);
    }
    for (const item of next.values()) {
      if (!(item.confidence >= publishThreshold)) errors.push(`${file}: ${item.id} is below the publish threshold`);
      if (ALLEGATION.test(`${item.title} ${item.excerpt ?? ''}`)) errors.push(`${file}: ${item.id} contains allegation wording`);
    }
    return errors;
  }
  if (before === null) return [`${file}: automation may not create this record`];
  return isDeepStrictEqual(withoutMetadata(before), withoutMetadata(after)) ? [] : [`${file}: automation may only update archive and link metadata here`];
}

function main() {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const { publish } = NewsQueries.parse(readYaml(join(DATA, 'config', 'news-queries.yaml'))).thresholds;
  const tracked = new Set(git('ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', 'data').split('\0').filter(Boolean));
  const changed = [
    ...git('diff', '--name-only', '--no-renames', '-z', 'HEAD', '--', 'data').split('\0'),
    ...git('ls-files', '--others', '--exclude-standard', '-z', '--', 'data').split('\0'),
  ].filter(Boolean);
  const errors = [...new Set(changed)].flatMap((file) => {
    if (!/\.(ya?ml|json)$/.test(file)) return [`${file}: automation may not change this file`];
    const path = join(ROOT, file);
    return automatedChangeErrors(file, tracked.has(file) ? YAML.parse(git('show', `HEAD:${file}`)) : null, existsSync(path) ? YAML.parse(readFileSync(path, 'utf8')) : null, publish);
  });
  for (const error of errors) console.error(`✗ ${error}`);
  logRun('guard-automated', { changed: changed.length, errors: errors.length });
  process.exitCode = errors.length ? 1 : 0;
}
if (import.meta.url === `file://${process.argv[1]}`) main();

import { join } from 'node:path';
import { REVIEW, readJson, writeJson, nowIst } from './io.ts';
import { ReviewFile, ReviewCandidate } from '../../schema/index.ts';

export const REVIEW_FILES = {
  news: 'news-lowconfidence.json',
  events: 'events-candidates.json',
  projects: 'projects-candidates.json',
  promises: 'promise-updates.json',
  questions: 'questions-candidates.json',
} as const;
export type ReviewKey = keyof typeof REVIEW_FILES;

export function loadReview(key: ReviewKey): ReviewCandidate[] {
  const f = readJson(join(REVIEW, REVIEW_FILES[key]), { items: [] });
  return ReviewFile.parse(f).items;
}

/** Append candidates whose id is not already queued. Returns how many were added. */
export function appendReview(key: ReviewKey, items: ReviewCandidate[], dryRun: boolean): number {
  const existing = loadReview(key);
  const ids = new Set(existing.map((i) => i.id));
  const fresh = items.map(item => ReviewCandidate.parse({ ...item, sources: [item.source] })).filter((i) => !ids.has(i.id) && (ids.add(i.id), true));
  if (fresh.length && !dryRun) writeJson(join(REVIEW, REVIEW_FILES[key]), { generated: nowIst(), items: [...existing, ...fresh] });
  return fresh.length;
}

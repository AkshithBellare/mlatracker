import { createHash } from 'node:crypto';
import { tokens } from './kannada.ts';

const TRACKING = /^(utm_|fbclid|gclid|ocid|oc$|ref$|amp$|cmpid|ito$)/i;

/** Canonical form of an article URL: https, no tracking params, no fragment, no trailing slash, no /amp. */
export function canonicalizeUrl(u: string): string {
  const url = new URL(u);
  url.protocol = 'https:';
  url.hash = '';
  url.hostname = url.hostname.replace(/^(www\.|m\.|amp\.)/, '');
  for (const k of [...url.searchParams.keys()]) if (TRACKING.test(k)) url.searchParams.delete(k);
  url.pathname = url.pathname.replace(/\/amp\/?$/, '').replace(/\/+$/, '') || '/';
  return url.toString();
}

export const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
export const newsId = (canonicalUrl: string) => sha1(canonicalUrl);

/** Google News appends " - Publisher" to titles. */
export function stripPublisherSuffix(title: string, publisher?: string): string {
  if (publisher && title.endsWith(` - ${publisher}`)) return title.slice(0, -(publisher.length + 3)).trim();
  return title.replace(/\s+[-|–]\s+[^-|–]{2,60}$/, '').trim();
}

export function jaccard(a: string, b: string): number {
  const A = new Set(tokens(a));
  const B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

export interface Dedupable { id: string; canonical_url: string; title: string }

/** True if `item` duplicates anything already seen (same canonical URL or Jaccard ≥ threshold on titles). */
export function isDuplicate(item: Dedupable, seen: Dedupable[], threshold = 0.8): boolean {
  return seen.some((s) => s.id === item.id || s.canonical_url === item.canonical_url || jaccard(s.title, item.title) >= threshold);
}

/**
 * Google News RSS links are opaque. Older article ids embed the publisher URL in base64-encoded protobuf;
 * newer ones ("AU_yqL…") do not and cannot be resolved without Google's private API, which we do not call.
 * Returns the publisher URL when it can be decoded offline, else null (the Google News link is kept).
 */
export function decodeGoogleNewsUrl(link: string): string | null {
  try {
    const u = new URL(link);
    if (!u.hostname.endsWith('news.google.com')) return null;
    const id = u.pathname.split('/').pop() ?? '';
    const bytes = Buffer.from(id.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1');
    const m = bytes.match(/https?:\/\/[\x21-\x7e]+/);
    if (!m || m[0].includes('AU_yqL')) return null;
    return m[0].replace(/[\x00-\x1f]+.*$/, '');
  } catch {
    return null;
  }
}

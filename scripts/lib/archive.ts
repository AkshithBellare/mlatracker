import { politeFetch } from './http.ts';

export function snapshot(value: string | null, original: string): string | null {
  if (!value) return null;
  const candidate = new URL(value, 'https://web.archive.org');
  const match = candidate.pathname.match(/^\/web\/\d{14}\/(https?:\/\/.+)$/);
  if (candidate.hostname !== 'web.archive.org' || !match) return null;
  const target = new URL(match[1] + candidate.search);
  const requested = new URL(original);
  if (target.hostname !== requested.hostname || target.pathname !== requested.pathname || target.search !== requested.search) return null;
  candidate.protocol = 'https:';
  candidate.hash = requested.hash;
  return candidate.href;
}

export async function waybackLookup(url: string) {
  const response = await politeFetch('https://archive.org/wayback/available?timestamp=' + new Date().toISOString().slice(0,10).replace(/-/g,'') + '&url=' + encodeURIComponent(url.split('#')[0]), { skipRobots: true, retries: 0, timeoutMs: 15000 });
  if (!response.ok) throw new Error('Wayback lookup HTTP ' + response.status);
  const result = await response.json() as { archived_snapshots?: { closest?: { url: string; status: string } } };
  const hit = result.archived_snapshots?.closest;
  return hit?.status === '200' ? snapshot(hit.url, url) : null;
}

export async function waybackSave(url: string) {
  const response = await politeFetch('https://web.archive.org/save/' + url.split('#')[0], { minIntervalMs: 10_000, skipRobots: true, retries: 0, timeoutMs: 90000 });
  if (!response.ok) throw new Error('Wayback save HTTP ' + response.status);
  return snapshot(response.headers.get('content-location') ?? response.url, url);
}

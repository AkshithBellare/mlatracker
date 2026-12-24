/**
 * Polite HTTP: descriptive User-Agent, ≤ 1 request/sec per host, robots.txt respected, retries on 5xx.
 * Never used to get past logins, CAPTCHAs or paywalls.
 */
export const USER_AGENT = 'Mozilla/5.0 (compatible; WhatsMyMLADoingFetcher/1.0; +https://putturcity.com/mla/about)';

const lastHit = new Map<string, number>();
const robotsCache = new Map<string, string[]>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface FetchOpts { minIntervalMs?: number; method?: string; headers?: Record<string, string>; body?: string; retries?: number; timeoutMs?: number; skipRobots?: boolean }

async function throttle(host: string, minIntervalMs: number) {
  const prev = lastHit.get(host) ?? 0;
  const slot = Math.max(Date.now(), prev + minIntervalMs);
  lastHit.set(host, slot);
  const wait = slot - Date.now();
  if (wait > 0) await sleep(wait);
}

/** Disallow rules for User-agent: * (and our bot). Simple prefix matching with * wildcards. */
export function parseRobots(txt: string): string[] {
  const rules: string[] = [];
  let applies = false;
  let sawRule = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const [, k, v] = m;
    if (k.toLowerCase() === 'user-agent') {
      applies = (!sawRule && applies) || v === '*' || /whatsmymladoing/i.test(v);
      sawRule = false;
    } else {
      sawRule = true;
      if (applies && k.toLowerCase() === 'disallow' && v) rules.push(v);
    }
  }
  return rules;
}
export function robotsAllows(rules: string[], path: string): boolean {
  return !rules.some((r) => {
    const re = new RegExp('^' + r.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*'));
    return re.test(path);
  });
}

async function allowedByRobots(url: URL): Promise<boolean> {
  const origin = url.origin;
  if (!robotsCache.has(origin)) {
    try {
      await throttle(url.host, 1000);
      const r = await fetch(`${origin}/robots.txt`, { redirect: 'manual', headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) });
      robotsCache.set(origin, r.ok ? parseRobots(await r.text()) : [404, 410].includes(r.status) ? [] : ['/']);
    } catch {
      robotsCache.set(origin, ['/']);
    }
  }
  return robotsAllows(robotsCache.get(origin)!, url.pathname + url.search);
}

export class RobotsDisallowed extends Error {}

export async function politeFetch(input: string, opts: FetchOpts = {}, redirects = 0): Promise<Response> {
  const url = new URL(input);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`bad protocol ${url.protocol}`);
  if (/(^|\.)(facebook\.com|instagram\.com|x\.com|twitter\.com)$/.test(url.hostname)) throw new RobotsDisallowed('Social account crawling disabled');
  if (!opts.skipRobots && !(await allowedByRobots(url))) throw new RobotsDisallowed(`robots.txt disallows ${input}`);
  const retries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    await throttle(url.host, opts.minIntervalMs ?? 1000);
    try {
      const res = await fetch(url, {
        method: opts.method ?? 'GET',
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-IN,en;q=0.8,kn;q=0.7', ...opts.headers },
        body: opts.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      });
      if ([301,302,303,307,308].includes(res.status) && res.headers.has('location')) {
        if (redirects >= 5) throw new Error('Too many redirects');
        const next = new URL(res.headers.get('location')!, url);
        await res.body?.cancel();
        return politeFetch(next.href, { ...opts, skipRobots: opts.skipRobots && next.origin === url.origin }, redirects + 1);
      }
      if (res.status >= 500 && attempt < retries) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      return res;
    } catch (e) {
      if (attempt >= retries) throw e;
      await sleep(2000 * (attempt + 1));
    }
  }
}

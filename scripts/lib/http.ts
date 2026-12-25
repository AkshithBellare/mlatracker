/**
 * Polite HTTP: descriptive User-Agent, ≤ 1 request/sec per host, robots.txt respected, retries on 5xx.
 * Never used to get past logins, CAPTCHAs or paywalls.
 */
import { existsSync, readFileSync } from 'node:fs';
import { rootCertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { Agent, fetch as undiciFetch, type Response as UndiciResponse } from 'undici';

export const USER_AGENT = 'Mozilla/5.0 (compatible; WhatsMyMLADoingFetcher/1.0; +https://putturcity.com/mla/about)';

const EXTRA_CA_PATH = fileURLToPath(new URL('../certs/letsencrypt-gen-y.pem', import.meta.url));
const tlsAgent = existsSync(EXTRA_CA_PATH)
  ? new Agent({ connect: { ca: [...rootCertificates, readFileSync(EXTRA_CA_PATH, 'utf8')] } })
  : undefined;

const lastHit = new Map<string, number>();
export interface RobotsRule { allow: boolean; pattern: string }
const robotsCache = new Map<string, RobotsRule[]>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface FetchOpts { minIntervalMs?: number; method?: string; headers?: Record<string, string>; body?: string; retries?: number; timeoutMs?: number; skipRobots?: boolean }

async function throttle(host: string, minIntervalMs: number) {
  const prev = lastHit.get(host) ?? 0;
  const slot = Math.max(Date.now(), prev + minIntervalMs);
  lastHit.set(host, slot);
  const wait = slot - Date.now();
  if (wait > 0) await sleep(wait);
}

/** Disallow and Allow rules for User-agent: * (and our bot). Prefix matching with * wildcards. */
export function parseRobots(txt: string): RobotsRule[] {
  const rules: RobotsRule[] = [];
  let applies = false;
  let sawRule = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const [, k, v] = m;
    const key = k.toLowerCase();
    if (key === 'user-agent') {
      applies = (!sawRule && applies) || v === '*' || /whatsmymladoing/i.test(v);
      sawRule = false;
    } else {
      sawRule = true;
      if (applies && (key === 'disallow' || key === 'allow') && v) {
        rules.push({ allow: key === 'allow', pattern: v });
      }
    }
  }
  return rules;
}

export function robotsAllows(rules: Array<RobotsRule | string>, path: string): boolean {
  let bestLen = -1;
  let allowed = true;
  for (const entry of rules) {
    const rule: RobotsRule = typeof entry === 'string' ? { allow: false, pattern: entry } : entry;
    const anchoredEnd = rule.pattern.endsWith('$');
    const body = anchoredEnd ? rule.pattern.slice(0, -1) : rule.pattern;
    const re = new RegExp('^' + body.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + (anchoredEnd ? '$' : ''));
    if (!re.test(path)) continue;
    const len = rule.pattern.length;
    // RFC 9309: longest matching pattern wins; ties favor Allow.
    if (len > bestLen || (len === bestLen && rule.allow)) {
      bestLen = len;
      allowed = rule.allow;
    }
  }
  return allowed;
}

async function fetchRobots(url: URL, redirects = 0): Promise<UndiciResponse> {
  await throttle(url.host, 1000);
  const res = await undiciFetch(url, {
    dispatcher: tlsAgent,
    redirect: 'manual',
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain, */*;q=0.1' },
    signal: AbortSignal.timeout(15_000),
  });
  if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.has('location') && redirects < 5) {
    const next = new URL(res.headers.get('location')!, url);
    await res.body?.cancel();
    return fetchRobots(next, redirects + 1);
  }
  return res;
}

async function allowedByRobots(url: URL): Promise<boolean> {
  const origin = url.origin;
  if (!robotsCache.has(origin)) {
    const r = await fetchRobots(new URL(`${origin}/robots.txt`));
    if (r.ok) {
      robotsCache.set(origin, parseRobots(await r.text()));
    } else if (r.status === 404 || r.status === 410) {
      await r.body?.cancel();
      robotsCache.set(origin, []);
    } else if (r.status === 401 || r.status === 403) {
      await r.body?.cancel();
      robotsCache.set(origin, [{ allow: false, pattern: '/' }]);
    } else {
      await r.body?.cancel();
      throw new Error(`robots.txt returned HTTP ${r.status}`);
    }
  }
  return robotsAllows(robotsCache.get(origin)!, url.pathname + url.search);
}

export class RobotsDisallowed extends Error {}

export async function politeFetch(input: string, opts: FetchOpts = {}, redirects = 0): Promise<UndiciResponse> {
  const url = new URL(input);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`bad protocol ${url.protocol}`);
  if (/(^|\.)(facebook\.com|instagram\.com|x\.com|twitter\.com)$/.test(url.hostname)) throw new RobotsDisallowed('Social account crawling disabled');
  if (!opts.skipRobots && !(await allowedByRobots(url))) throw new RobotsDisallowed(`robots.txt disallows ${input}`);
  const retries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    await throttle(url.host, opts.minIntervalMs ?? 1000);
    try {
      const res = await undiciFetch(url, {
        dispatcher: tlsAgent,
        method: opts.method ?? 'GET',
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-IN,en;q=0.8,kn;q=0.7', ...opts.headers },
        body: opts.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      });
      if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.has('location')) {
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

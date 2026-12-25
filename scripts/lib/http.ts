/**
 * Polite HTTP: descriptive User-Agent, ≤ 1 request/sec per host, robots.txt respected, retries on 5xx.
 * Uses Node's built-in node:http/node:https (avoiding Fetch's browser sec-fetch-* headers) with
 * Let's Encrypt's Generation Y cross-signed intermediates added to the CA bundle for strict TLS.
 * Never used to get past logins, CAPTCHAs or paywalls.
 */
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { rootCertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';

export const USER_AGENT = 'Mozilla/5.0 (compatible; WhatsMyMLADoingFetcher/1.0; +https://putturcity.com/mla/about)';

const EXTRA_CA_PATH = fileURLToPath(new URL('../certs/letsencrypt-gen-y.pem', import.meta.url));
const httpsAgent = new https.Agent({
  ca: existsSync(EXTRA_CA_PATH)
    ? [...rootCertificates, readFileSync(EXTRA_CA_PATH, 'utf8')]
    : [...rootCertificates],
  keepAlive: false,
});

const lastHit = new Map<string, number>();
export interface RobotsRule { allow: boolean; pattern: string }
const robotsCache = new Map<string, RobotsRule[]>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface FetchOpts { minIntervalMs?: number; method?: string; headers?: Record<string, string>; body?: string; retries?: number; timeoutMs?: number; skipRobots?: boolean }

function requestOnce(url: URL, opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }): Promise<Response> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(url, {
      method: opts.method ?? 'GET',
      agent: url.protocol === 'https:' ? httpsAgent : undefined,
      headers: { 'Accept-Encoding': 'gzip, deflate, br', ...opts.headers },
      timeout: opts.timeoutMs ?? 30_000,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v == null) continue;
          if (Array.isArray(v)) for (const item of v) headers.append(k, item);
          else headers.set(k, v);
        }
        const raw = Buffer.concat(chunks);
        let body: Buffer = raw;
        const enc = (res.headers['content-encoding'] ?? '').toLowerCase();
        try {
          if (raw.length && enc.includes('gzip')) body = gunzipSync(raw);
          else if (raw.length && enc.includes('br')) body = brotliDecompressSync(raw);
          else if (raw.length && enc.includes('deflate')) body = inflateSync(raw);
        } catch {
          body = raw;
        }
        headers.delete('content-encoding');
        headers.delete('content-length');
        const noBodyStatus = status === 204 || status === 205 || status === 304 || (opts.method ?? 'GET').toUpperCase() === 'HEAD';
        resolve(new Response(noBodyStatus ? null : new Uint8Array(body), { status, headers }));
      });
    });
    req.on('timeout', () => req.destroy(new Error(`Request timed out after ${opts.timeoutMs ?? 30_000}ms`)));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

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

async function fetchRobots(url: URL, redirects = 0): Promise<Response> {
  await throttle(url.host, 1000);
  const res = await requestOnce(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain, */*;q=0.1' },
    timeoutMs: 15_000,
  });
  if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.has('location') && redirects < 5) {
    const next = new URL(res.headers.get('location')!, url);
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
      robotsCache.set(origin, []);
    } else if (r.status === 401 || r.status === 403) {
      robotsCache.set(origin, [{ allow: false, pattern: '/' }]);
    } else {
      throw new Error(`robots.txt returned HTTP ${r.status}`);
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
      const res = await requestOnce(url, {
        method: opts.method ?? 'GET',
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-IN,en;q=0.8,kn;q=0.7', ...opts.headers },
        body: opts.body,
        timeoutMs: opts.timeoutMs ?? 30_000,
      });
      if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.has('location')) {
        if (redirects >= 5) throw new Error('Too many redirects');
        const next = new URL(res.headers.get('location')!, url);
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

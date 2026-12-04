/** Refresh public permalinks using an authorized Meta Page token. */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { FacebookPosts } from '../schema/index.ts';
import { parseArgs } from './lib/args.ts';
import { DATA, readJson, toIst, writeJson } from './lib/io.ts';

const PAGE_ID = '1528166434074762';
const GRAPH = 'https://graph.facebook.com/v27.0';
const recentPostsPath = join(DATA, 'facebook-posts.json');

const rows = z.object({
  data: z.array(z.object({
    id: z.string(),
    created_time: z.string().refine(value => Number.isFinite(Date.parse(value)), 'expected a publication time'),
    permalink_url: z.string().optional(),
    is_hidden: z.boolean().optional(),
    privacy: z.object({ value: z.string().optional() }).optional(),
  })),
});

type Edge = 'published_posts' | 'video_reels';

async function fetchEdge(edge: Edge, token: string, request: typeof fetch) {
  const url = new URL(`${GRAPH}/${PAGE_ID}/${edge}`);
  url.searchParams.set('limit', '25');
  url.searchParams.set('fields', edge === 'video_reels'
    ? 'id,created_time'
    : 'id,created_time,permalink_url,is_hidden,privacy');
  const response = await request(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${edge} returned HTTP ${response.status}`);
  const result = rows.safeParse(await response.json());
  if (!result.success) throw new Error(`${edge} returned unexpected post data`);
  return result.data.data;
}

export async function collectFacebookPosts(token: string, request: typeof fetch = fetch) {
  // Published Posts excludes Reels. Collect both before replacing the previous snapshot.
  const [posts, reels] = await Promise.all([
    fetchEdge('published_posts', token, request),
    fetchEdge('video_reels', token, request),
  ]);
  const candidates = [
    ...posts.filter(post => !post.is_hidden && (!post.privacy?.value || post.privacy.value === 'EVERYONE'))
      .filter(post => post.permalink_url)
      .map(post => ({ url: post.permalink_url!, time: post.created_time })),
    ...reels.filter(reel => /^\d+$/.test(reel.id))
      .map(reel => ({ url: `https://www.facebook.com/reel/${reel.id}/`, time: reel.created_time })),
  ];
  const result = new Map<string, { url: string; published: string }>();
  for (const item of candidates.sort((a, b) => Date.parse(b.time) - Date.parse(a.time))) {
    const url = new URL(item.url);
    if (url.protocol !== 'https:' || !['facebook.com', 'www.facebook.com', 'm.facebook.com'].includes(url.host)) continue;
    url.hostname = 'www.facebook.com';
    url.hash = '';
    // These parameters identify posts linked through Facebook’s permalink or photo viewer.
    for (const key of Array.from(url.searchParams.keys())) {
      if (!['story_fbid', 'id', 'fbid', 'v'].includes(key)) url.searchParams.delete(key);
    }
    if (url.searchParams.size === 0) url.pathname = url.pathname.replace(/\/+$/, '');
    if (!result.has(url.href)) result.set(url.href, { url: url.href, published: toIst(new Date(item.time)) });
  }
  return FacebookPosts.parse([...result.values()].slice(0, 10));
}

async function main() {
  const token = process.env.MLA_FACEBOOK_PAGE_TOKEN?.trim();
  if (!token) {
    console.log('MLA_FACEBOOK_PAGE_TOKEN is unset. Keeping the existing Facebook posts.');
    return;
  }
  try {
    const posts = await collectFacebookPosts(token);
    if (!posts.length) throw new Error('No public posts returned');
    const previous = readJson(recentPostsPath, []);
    if (!parseArgs().dryRun && JSON.stringify(posts) !== JSON.stringify(previous)) {
      writeJson(recentPostsPath, posts);
    }
    console.log(`Facebook returned ${posts.length} recent public posts.`);
  } catch {
    // Raw API errors and response bodies can contain sensitive details.
    console.error('Facebook refresh failed. Check Page access and token expiry. Keeping the previous posts.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

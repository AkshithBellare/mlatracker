/**
 * Compile data/ → api/v1/ (brief §6.7, §7). Every JSON file is checked against its schema before writing.
 * Files are only rewritten when their content (ignoring generated_at) changed, to keep git diffs meaningful.
 * Env: BUILD_DATE=YYYY-MM-DD to pin "today" (tests, reproducible builds).
 */
import { join } from 'node:path';
import { existsSync, readFileSync, readdirSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { Feed } from 'feed';
import { API, DATA, writeAtomic, nowIst, readJson } from './lib/io.ts';
import { parseArgs } from './lib/args.ts';
import { loadAll, collectSources, type Loaded } from './lib/load.ts';
import { logRun } from './lib/log.ts';
import { API_SCHEMAS } from '../schema/index.ts';
import type { EventRecord, NewsItem, Project } from '../schema/index.ts';

const DAY = 86_400_000;
const SITE = process.env.SITE_URL ?? 'https://putturcity.com/mla';
const API_PUBLIC = process.env.API_PUBLIC_URL ?? 'https://akshithbellare.github.io/mlatracker/api/v1';

const istToday = () => process.env.BUILD_DATE ?? new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const d = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00+05:30`).getTime();
const daysBetween = (a: string, b: string) => Math.round((d(b) - d(a)) / DAY);
const maxDate = (xs: Array<string | undefined>) => xs.filter(Boolean).sort().at(-1) ?? null;
const countBy = <T>(xs: T[], key: (x: T) => string) => xs.reduce<Record<string, number>>((m, x) => ((m[key(x)] = (m[key(x)] ?? 0) + 1), m), {});
/** Monday (IST) of the week containing date s. */
const weekStart = (s: string) => {
  const t = d(s);
  const dow = (new Date(t + 330 * 60_000).getUTCDay() + 6) % 7;
  return new Date(t - dow * DAY + 330 * 60_000).toISOString().slice(0, 10);
};

export function eventEnd(e: EventRecord): string {
  return (e.end ?? e.start).slice(0, 10);
}

export function splitEvents(events: EventRecord[], today: string) {
  const sorted = [...events].sort((a, b) => a.start.localeCompare(b.start));
  const upcoming = sorted.filter((e) => eventEnd(e) >= today && daysBetween(today, e.start.slice(0, 10)) <= 90 && e.status !== 'cancelled');
  const past = sorted.filter((e) => eventEnd(e) < today && daysBetween(eventEnd(e), today) <= 365).reverse();
  const in_session_now = sorted.find((e) => e.type === 'assembly_session' && e.status === 'scheduled' && (!e.sitting_days || e.sitting_days.includes(today)) && e.start.slice(0, 10) <= today && eventEnd(e) >= today) ?? null;
  const next_public_appearance = upcoming.find((e) => e.type !== 'assembly_session' && e.status === 'scheduled' && e.start.slice(0, 10) >= today) ?? null;
  return { upcoming, past, next_public_appearance, in_session_now };
}

const FUNDED = new Set(['sanctioned', 'tendered', 'in_progress', 'completed']);

export function buildMeta(data: Loaded, today: string, generated: string) {
  const funded = data.projects.filter((p) => FUNDED.has(p.status) && p.budget_inr && p.budget_basis === 'official_record' && p.milestones.some(m => m.stage === 'sanctioned' && m.basis === 'official_record'));
  const fundsSum = funded.reduce((s, p) => s + (p.budget_inr ?? 0), 0);
  const att = data.record.attendance.items.at(-1);
  const firstMilestone = (p: Project) => p.milestones.map((m) => m.date).sort()[0];
  return {
    next_public_appearance: splitEvents(data.events, today).next_public_appearance,
    schema_version: 1 as const,
    version: '1.0.0',
    generated_at: generated,
    last_updated: {
      news: maxDate(data.news.map((n) => n.fetched)),
      projects: maxDate(data.projects.map((p) => p.updated)),
      events: maxDate(data.events.map((e) => e.updated)),
      promises: maxDate(data.promises.map((p) => p.updated)),
      record: maxDate(Object.values(data.record).flatMap((r) => r.items.flatMap((i: { sources: Array<{ accessed: string }> }) => i.sources.map((s) => s.accessed)))),
      profile: maxDate([data.profile.updated, data.office.updated, ...data.facts.map((f) => f.updated)]),
    },
    counts: {
      projects_total: data.projects.length,
      projects_by_status: countBy(data.projects, (p) => p.status),
      projects_new_30d: data.projects.filter((p) => daysBetween(firstMilestone(p), today) <= 30 && firstMilestone(p) <= today).length,
      promises_total: data.promises.length,
      promises_by_status: countBy(data.promises, (p) => p.status),
      sources_total: uniqueSources(data).length,
      days_in_office: Math.max(0, daysBetween(data.profile.term_start, today)),
      days_left_in_term: Math.max(0, daysBetween(today, data.profile.term_end_expected)),
      funds_sanctioned_inr: funded.length ? fundsSum : null,
      funds_sanctioned_basis: funded.length ? `Official sanction evidence for ${funded.length} tracked projects.` : null,
      funds_categories: new Set(funded.map((p) => p.category)).size,
      news_total: data.news.length,
      news_new_today: data.news.filter((n) => n.fetched.slice(0, 10) === today).length,
      attendance_pct: att?.attendance_pct ?? null,
      state_attendance_pct: att?.state_average_pct ?? null,
      attendance_period: att ? `${att.from} to ${att.to}` : null,
    },
    endpoints: ['meta.json', 'profile.json', 'elections.json', 'projects.json', 'projects/<slug>.json', 'promises.json', 'events.json', 'events.ics', 'news.json', 'news/<yyyy>.json', 'record.json', 'corrections.json', 'sources.json', 'feed.xml', 'types.d.ts', 'schema/*.schema.json', 'media/*'],
  };
}

function refOf(data: Loaded, x: unknown): string {
  return (data.files.get(x) ?? '').replace(/^data\//, '').replace(/\.ya?ml(#\d+)?$/, '');
}

export function uniqueSources(data: Loaded) {
  const map = new Map<string, ReturnType<typeof collectSources>[number]['source'] & { cited_by: string[] }>();
  const add = (owner: unknown, ref: string) => {
    for (const { source } of collectSources(owner)) {
      const cur = map.get(source.url) ?? { ...source, cited_by: [] };
      if (!cur.archived_url && source.archived_url) cur.archived_url = source.archived_url;
      if (!cur.cited_by.includes(ref)) cur.cited_by.push(ref);
      map.set(source.url, cur);
    }
  };
  add(data.profile, 'profile');
  add(data.office, 'office');
  data.news.forEach(n => add(n, `news/${n.id}`));
  add(data.corrections, 'corrections');
  data.elections.forEach((e) => add(e, `elections/${e.year}`));
  data.affidavits.forEach((a) => add(a, `affidavits/${a.year}`));
  data.projects.forEach((p) => add(p, `projects/${p.slug}`));
  data.promises.forEach((p) => add(p, `promises/${p.id}`));
  data.events.forEach((e) => add(e, `events/${e.slug}`));
  data.facts.forEach((f) => add(f, `facts/${f.slug}`));
  for (const [k, r] of Object.entries(data.record)) r.items.forEach((i: unknown) => add(i, `record/${k}`));
  void refOf;
  return [...map.values()].sort((a, b) => a.url.localeCompare(b.url));
}

function newsJson(data: Loaded, today: string) {
  const items = [...data.news].sort((a, b) => b.published.localeCompare(a.published));
  const weeks: Array<{ week_start: string; count: number }> = [];
  const thisWeek = weekStart(today);
  for (let i = 11; i >= 0; i--) {
    const ws = new Date(d(thisWeek) - i * 7 * DAY + 330 * 60_000).toISOString().slice(0, 10);
    weeks.push({ week_start: ws, count: items.filter((n) => weekStart(n.published) === ws).length });
  }
  const pubCfg = new Map(data.sources.publishers.map((p) => [p.name, p]));
  const top = Object.entries(countBy(items, (n) => n.publisher)).sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([publisher, count]) => ({ publisher, count, ...(pubCfg.get(publisher) ? { logo_abbr: pubCfg.get(publisher)!.logo_abbr, color: pubCfg.get(publisher)!.color } : {}) }));
  const topics = Object.entries(countBy(items.flatMap((n) => n.topics), (t) => t)).sort((a, b) => b[1] - a[1]).map(([topic, count]) => ({ topic, count }));
  return { items: items.slice(0, 200), weekly_counts: weeks, top_sources: top, topic_counts: topics, total: items.length };
}

function recordJson(data: Loaded) {
  const r = data.record;
  const val = <T>(f: { available: boolean; items: T[] }) => (f.available ? f.items : null);
  const att = r.attendance.items.at(-1);
  return {
    attendance: val(r.attendance), questions: val(r.questions), debates: val(r.debates), lad_fund: val(r.lad_fund), committees: val(r.committees),
    state_averages: { attendance_pct: att?.state_average_pct ?? null, sources: att?.sources ?? [] },
    question_topic_counts: Object.entries(countBy(r.questions.items, (q) => q.topic)).map(([topic, count]) => ({ topic, count })),
    pending_rti: Object.entries(r).filter(([, f]) => f.pending_rti).map(([k]) => k),
    notes: Object.fromEntries(Object.entries(r).filter(([, f]) => f.note).map(([k, f]) => [k, f.note!])),
  };
}

// ---------- ICS (RFC 5545), hand-written for deterministic output
const icsEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const fold = (line: string) => {
  const out: string[] = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > 73) { out.push(cur); cur = ' ' + ch; } else cur += ch;
  }
  out.push(cur);
  return out.join('\r\n');
};
function icsDate(v: string, allDay: boolean, end = false) {
  if (allDay || v.length === 10) {
    const t = d(v) + (end ? DAY : 0);
    return `;VALUE=DATE:${new Date(t + 330 * 60_000).toISOString().slice(0, 10).replace(/-/g, '')}`;
  }
  const utc = new Date(v.length === 22 ? v.replace('+05:30', ':00+05:30') : v).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  return `:${utc}`;
}
export function buildIcs(events: EventRecord[], stamp: string): string {
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//putturcity.com//Whats My MLA Doing//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    "X-WR-CALNAME:What's My MLA Doing? Puttur MLA public events", 'X-WR-TIMEZONE:Asia/Kolkata'];
  const dtstamp = new Date(stamp).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  for (const e of events.filter((x) => x.status !== 'cancelled')) {
    const dateRange = e.end?.length === 10;
    const allDay = e.all_day ?? (e.start.length === 10 || dateRange);
    const sittingDays = e.sitting_days?.length ? [...e.sitting_days].sort() : null;
    const end = sittingDays ? sittingDays[0] : e.end ?? (allDay ? e.start : undefined);
    L.push('BEGIN:VEVENT', `UID:${e.slug}@putturcity.com`, `DTSTAMP:${dtstamp}`, `DTSTART${icsDate(sittingDays?.[0] ?? e.start, allDay)}`,
      ...(end && (allDay || end.length > 10) ? [`DTEND${icsDate(end, allDay, allDay)}`] : []),
      ...(sittingDays && sittingDays.length > 1 ? [fold('RDATE;VALUE=DATE:' + sittingDays.slice(1).map(day => day.replace(/-/g,'')).join(','))] : []),
      fold(`SUMMARY:${icsEsc(e.title.en)}`), fold(`LOCATION:${icsEsc([e.venue.name, e.venue.address].filter(Boolean).join(', '))}`),
      fold(`DESCRIPTION:${icsEsc(`${e.outcome?.en ? e.outcome.en + '\n' : ''}Source: ${e.sources[0].url}`)}`),
      `URL:${SITE}/events/${e.slug}`, `STATUS:${e.status === 'postponed' ? 'TENTATIVE' : 'CONFIRMED'}`, 'END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.join('\r\n') + '\r\n';
}

function buildFeed(data: Loaded, generated: string): string {
  const feed = new Feed({ title: "What's My MLA Doing? Puttur", description: 'News mentions and project updates for the Puttur MLA, with sources.', id: SITE, link: SITE, language: 'en', copyright: 'Headlines and links belong to their publishers.', updated: new Date(generated), feedLinks: { rss: `${API_PUBLIC}/feed.xml` } });
  const entries: Array<{ title: string; link: string; date: string; description: string; id: string }> = [];
  for (const n of data.news) entries.push({ title: `${n.title} (${n.publisher})`, link: n.sources[0].link_status === 'dead' ? n.sources[0].archived_url ?? n.url : n.url, date: n.published, description: n.excerpt ?? '', id: n.id });
  for (const p of data.projects) for (const m of p.milestones)
    entries.push({ title: `Project update: ${p.title.en} (${m.stage.replace('_', ' ')})`, link: `${SITE}/projects/${p.slug}`, date: `${m.date}T09:00:00+05:30`, description: m.note ?? '', id: `${p.slug}:${m.stage}:${m.date}` });
  entries.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 100).forEach((e) => feed.addItem({ title: e.title, id: e.id, link: e.link, date: new Date(e.date), description: e.description }));
  return feed.rss2();
}

/** Write only if the content (minus generated_at) changed. */
function emit(path: string, content: string, written: string[]) {
  const strip = (s: string) => s.replace(/"generated_at": "[^"]*"/, '').replace(/DTSTAMP:\S+/g, '').replace(/<lastBuildDate>.*?<\/lastBuildDate>/, '');
  if (existsSync(path) && strip(readFileSync(path, 'utf8')) === strip(content)) return;
  writeAtomic(path, content);
  written.push(path);
}

export function buildApi(outDir = API, opts: { dryRun?: boolean } = {}) {
  const { data, errors } = loadAll();
  if (errors.length) {
    for (const e of errors) console.error(`✗ ${e.file}: ${e.message}`);
    throw new Error(`data/ has ${errors.length} validation error(s); run pnpm validate`);
  }
  const today = istToday();
  const generated = process.env.BUILD_DATE ? `${today}T06:00:00+05:30` : nowIst();
  const out: Record<string, unknown> = {};
  const check = (name: keyof typeof API_SCHEMAS, file: string, v: unknown) => {
    const r = API_SCHEMAS[name].safeParse(v);
    if (!r.success) throw new Error(`${file} does not match its schema: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    out[file] = v;
  };
  check('meta', 'meta.json', buildMeta(data, today, generated));
  check('profile', 'profile.json', { profile: data.profile, office: data.office, facts: data.facts, facebook_posts: readJson(join(DATA, 'facebook-posts.json'), []) });
  check('elections', 'elections.json', { elections: [...data.elections].sort((a, b) => b.year - a.year), affidavits: [...data.affidavits].sort((a, b) => b.year - a.year) });
  const lastMs = (p: Project) => [...p.milestones].sort((a, b) => a.date.localeCompare(b.date)).at(-1)!;
  const projects = [...data.projects].sort((a, b) => lastMs(b).date.localeCompare(lastMs(a).date));
  check('projects', 'projects.json', {
    projects: projects.map(({ milestones, photos, ...p }) => {
      void photos;
      const { sources, ...lm } = lastMs({ ...p, milestones } as Project);
      void sources;
      return { ...p, source_count: new Set(collectSources({ milestones, sources: p.sources }).map((s) => s.source.url)).size, last_milestone: lm };
    }),
    counts: countBy(data.projects, (p) => p.status), total: data.projects.length,
  });
  const newsById = new Map(data.news.map((n) => [n.id, n]));
  for (const p of projects) {
    const related: NewsItem[] = (p.related_news ?? []).map((id) => newsById.get(id)).filter((n): n is NewsItem => !!n);
    check('project-detail', `projects/${p.slug}.json`, { ...p, milestones: [...p.milestones].sort((a, b) => a.date.localeCompare(b.date)), related_news_items: related });
  }
  const order = ['delivered', 'partially_delivered', 'in_progress', 'not_started', 'stalled', 'unclear'];
  check('promises', 'promises.json', { promises: [...data.promises].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.made_on.localeCompare(b.made_on)), counts: countBy(data.promises, (p) => p.status), total: data.promises.length });
  check('events', 'events.json', splitEvents(data.events, today));
  check('news', 'news.json', newsJson(data, today));
  for (const y of new Set(data.news.map((n) => n.published.slice(0, 4))))
    check('news-year', `news/${y}.json`, { year: Number(y), items: data.news.filter((n) => n.published.startsWith(y)).sort((a, b) => b.published.localeCompare(a.published)) });
  check('record', 'record.json', recordJson(data));
  check('corrections', 'corrections.json', data.corrections);
  const sources = uniqueSources(data);
  check('sources', 'sources.json', { sources, total: sources.length });

  const written: string[] = [];
  if (opts.dryRun) return { written: Object.keys(out), files: out };
  for (const [file, v] of Object.entries(out)) emit(join(outDir, file), JSON.stringify(v, null, 2) + '\n', written);
  emit(join(outDir, 'events.ics'), buildIcs(data.events, generated), written);
  emit(join(outDir, 'feed.xml'), buildFeed(data, generated), written);
  // media
  const media = join(DATA, 'media');
  if (existsSync(media)) {
    mkdirSync(join(outDir, 'media'), { recursive: true });
    for (const f of readdirSync(media)) if (!f.startsWith('.')) copyFileSync(join(media, f), join(outDir, 'media', f));
  }
  // drop project detail files for removed projects
  const pdir = join(outDir, 'projects');
  if (existsSync(pdir)) for (const f of readdirSync(pdir)) if (!out[`projects/${f}`]) rmSync(join(pdir, f));
  return { written, files: out };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs();
  try {
    const r = buildApi(API, { dryRun: args.dryRun });
    logRun('build-api', { dry_run: args.dryRun, files: Object.keys(r.files).length + 2, changed: r.written.length });
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}

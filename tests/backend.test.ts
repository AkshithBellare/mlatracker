import { NewsQueries, SourcesConfig, TopicsConfig } from '../schema/index.ts';
import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractPdfLinks } from '../scripts/fetch-assembly.ts';
import { parseCsv, tenderCandidates } from '../scripts/fetch-tenders.ts';
import { parseRss, parseSitemap, parseWordPressPosts, routeItems } from '../scripts/fetch-news.ts';
import { parseClaims } from '../scripts/extract-candidates.ts';
import { snapshot } from '../scripts/lib/archive.ts';
import { buildApi } from '../scripts/build-api.ts';
import { runValidation } from '../scripts/validate.ts';
const fixture = (name: string) => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');
test('assembly index resolves and deduplicates document links', () => {
  expect(extractPdfLinks(fixture('assembly.html'), 'https://example.org/')).toEqual([{url:'https://example.org/questions/agenda.pdf',label:'Agenda'}]);
});
test('manual tender import keeps quoted fields and queues a draft', () => {
  const [draft] = tenderCandidates(parseCsv(fixture('tenders.csv')), '2026-12-04');
  expect(draft.headline).toBe('Puttur, test road');
  expect(draft.status).toBe('unverified');
});
test('RSS reader preserves publisher URL', () => {
  expect(parseRss(fixture('feed.xml'), 'publisher_rss', 'en')[0].link).toBe('https://example.org/fixture');
});
test('rejects unsupported extraction and mismatched archive target', () => {
  expect(() => parseClaims('[{"kind":"event","claim":"test","quote":"missing"}]', 'public meeting')).toThrow();
  expect(snapshot('/web/20260101000000/https://example.org/a','https://example.org/b')).toBeNull();
});
test('all compiled record endpoints satisfy schemas and frontend envelopes', () => {
  expect(runValidation({base:null})).toEqual([]);
  const {files} = buildApi(undefined, {dryRun:true});
  expect(files['meta.json']).toMatchObject({schema_version:1});
  expect(files['projects.json']).toHaveProperty('projects');
});
import { verdict } from '../scripts/check-links.ts';
import { Ajv } from 'ajv';
import { readJson, readYaml, API, listFiles } from '../scripts/lib/io.ts';
import { join, relative } from 'node:path';
test('a failed connection preserves the previous known link state', () => {
  for (const row of JSON.parse(fixture('links.json'))) expect(verdict(row.status)).toBe(row.expected);
});
test('exported draft-07 schemas validate the on-disk payloads', () => {
  const ajv = new Ajv({strict:false,validateFormats:false});
  for (const file of listFiles(API, /\.json$/)) {
    const name = relative(API,file).replace(/\.json$/, '');
    if (name.startsWith('schema/')) continue;
    const schema = name.startsWith('projects/') ? 'project-detail' : name.startsWith('news/') ? 'news-year' : name;
    const check = ajv.getSchema(schema) ?? ajv.addSchema(readJson<object>(join(API, 'schema', schema+'.schema.json')), schema).getSchema(schema)!;
    expect(check(readJson(file)), name + ' ' + JSON.stringify(check.errors)).toBe(true);
  }
});
import { execFileSync } from 'node:child_process';
import YAML from 'yaml';
test.each([
  ['fetch-news', '--fixture=tests/fixtures/feed.xml'],
  ['add-news', '--file=tests/fixtures/manual-news.json'],
  ['fetch-assembly', '--fixture=tests/fixtures/assembly.html'],
  ['fetch-tenders', '--import=tests/fixtures/tenders.csv'],
  ['extract-candidates'], ['review-summary'], ['archive-sources', '--limit=0'],
  ['export-schema'], ['validate'], ['build-api'], ['review-summary', '--new'],
])('offline CLI preview for %s', (script, ...args) => {
  const output = execFileSync(process.execPath, ['--import','tsx','scripts/'+script+'.ts','--dry-run',...args], {encoding:'utf8'});
  expect(JSON.parse(output.trim().split('\n').at(-1)!)).toHaveProperty('script',script);
});
test('every scheduled job supports manual preview and the declared cadence', () => {
  for (const [name,cron] of Object.entries({'news-daily':'30 0 * * *','assembly-weekly':'0 2 * * 1','tenders-weekly':'0 3 * * 3','links-weekly':'0 4 * * 0','validate-pr':null,'build-publish':null})) {
    const workflow = YAML.parse(readFileSync('.github/workflows/'+name+'.yml','utf8'));
    expect(workflow.on.workflow_dispatch.inputs.dry_run.default).toBe(true);
    if (cron) expect(workflow.on.schedule).toContainEqual({cron});
  }
});

test('Suddi articles retain Kannada headlines and deduplicate across RSS and WordPress', () => {
  const url = 'https://puttur.suddinews.com/archives/123';
  const headline = 'ಟೋಲ್ ಗೇಟ್ ಸಮಸ್ಯೆ &#8211; ಪುತ್ತೂರು ಶಾಸಕ ಅಶೋಕ್ ರೈ';
  const rss = `<rss><channel><item><title><![CDATA[${headline}]]></title><link>${url}</link><pubDate>Fri, 04 Dec 2026 11:18:13 GMT</pubDate></item></channel></rss>`;
  const posts = parseWordPressPosts(JSON.stringify([
    { link: url, date_gmt: '2026-12-04T11:18:13', title: { rendered: headline }, excerpt: { rendered: '' } },
    { link: url + '4', date_gmt: '2026-12-04T11:18:13', title: { rendered: 'ಪುತ್ತೂರು ಸಾಂಸ್ಕೃತಿಕ ಕಾರ್ಯಕ್ರಮ' }, excerpt: { rendered: 'ಅಶೋಕ್ ಪಿ. ಸ್ವಾಗತಿಸಿದರು.' } },
  ]), 'kn');
  const config = {
    q: NewsQueries.parse(readYaml('data/config/news-queries.yaml')),
    s: SourcesConfig.parse(readYaml('data/config/sources.yaml')),
    t: TopicsConfig.parse(readYaml('data/config/topics.yaml')),
  };
  const routed = routeItems([...posts, ...parseRss(rss, 'publisher_rss', 'kn')], [], config, '2026-12-04T18:00:00+05:30');
  expect(routed.published).toHaveLength(1);
  expect(routed.published[0]).toMatchObject({
    publisher: 'Suddi News Puttur', via: 'publisher_api', lang: 'kn',
    published: '2026-12-04T16:48:13+05:30', title: headline.replace('&#8211;', '–'),
  });
  expect(routed.duplicates).toBe(1);
  expect(routed.dropped).toBe(1);
});

test('parseSitemap supports both Google News and plain lastmod sitemaps', () => {
  const now = Date.parse('2026-12-25T06:00:00Z');
  const xml = `
    <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
      <url>
        <loc>https://newskarnataka.com/karnataka/coastal/puttur-mla-ashok-rai-inspects-road-12345</loc>
        <lastmod>2026-12-24T10:00:00Z</lastmod>
      </url>
      <url>
        <loc>https://www.udayavani.com/news/puttur-update</loc>
        <news:news>
          <news:publication_date>2026-12-24T11:00:00Z</news:publication_date>
          <news:title>Puttur MLA Ashok Rai reviews water supply</news:title>
        </news:news>
      </url>
      <url>
        <loc>https://newskarnataka.com/karnataka/coastal/too-old-story-99</loc>
        <lastmod>2026-11-01T10:00:00Z</lastmod>
      </url>
    </urlset>
  `;
  const items = parseSitemap(xml, 'News Karnataka', 'en', 14, now);
  expect(items).toHaveLength(2);
  expect(items[0]).toMatchObject({
    title: 'puttur mla ashok rai inspects road',
    link: 'https://newskarnataka.com/karnataka/coastal/puttur-mla-ashok-rai-inspects-road-12345',
    via: 'publisher_sitemap',
    slugTitle: true,
  });
  expect(items[1]).toMatchObject({
    title: 'Puttur MLA Ashok Rai reviews water supply',
    link: 'https://www.udayavani.com/news/puttur-update',
    slugTitle: false,
  });
});

test('parseRss supports Atom feeds and parseClaims strips markdown code fences', () => {
  const atom = `
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>ಪುತ್ತೂರು ಶಾಸಕ ಅಶೋಕ್ ರೈ ಸಭೆ</title>
        <link rel="self" href="https://example.org/self"/>
        <link rel="alternate" href="https://example.org/post-1"/>
        <published>2026-12-24T12:00:00Z</published>
        <summary>ಅಭಿವೃದ್ಧಿ ಕಾಮಗಾರಿಗಳ ಪರಿಶೀಲನೆ</summary>
      </entry>
    </feed>
  `;
  const [entry] = parseRss(atom, 'publisher_rss', 'kn');
  expect(entry).toMatchObject({
    title: 'ಪುತ್ತೂರು ಶಾಸಕ ಅಶೋಕ್ ರೈ ಸಭೆ',
    link: 'https://example.org/post-1',
    pubDate: '2026-12-24T12:00:00Z',
    description: 'ಅಭಿವೃದ್ಧಿ ಕಾಮಗಾರಿಗಳ ಪರಿಶೀಲನೆ',
  });
  const fenced = '```json\n[{"kind":"event","claim":"Held review meeting","quote":"review meeting"}]\n```';
  expect(parseClaims(fenced, 'MLA held a review meeting in Puttur.')).toEqual([
    { kind: 'event', claim: 'Held review meeting', quote: 'review meeting' },
  ]);
});

import { automatedChangeErrors } from '../scripts/guard-automated.ts';
test('unattended commits may add confident news and source metadata only', () => {
  const check = (file: string, before: unknown, after: unknown) => automatedChangeErrors(file, before, after, 0.7).length;
  const news = 'data/news/2026/2026-12.json';
  const item = { id: 'a', title: 'Puttur MLA opens road', confidence: 0.8, sources: [{ url: 'https://example.org/a' }] };
  expect(check(news, null, [item])).toBe(0);
  expect(check(news, [item], [{ ...item, sources: [{ ...item.sources[0], archived_url: 'https://web.archive.org/x', link_status: 'ok' }] }])).toBe(0);
  expect(check(news, [], [{ ...item, confidence: 0.45 }])).toBe(1);
  expect(check(news, [], [{ ...item, title: 'Puttur MLA accused of fraud' }])).toBe(1);
  expect(check(news, [], [{ ...item, excerpt: 'ಭ್ರಷ್ಟಾಚಾರ ಆರೋಪ' }])).toBe(1);
  expect(check(news, [item], [{ ...item, title: 'Rewritten' }])).toBe(1);
  expect(check(news, [item], [])).toBe(1);
  const project = { slug: 'road', status: 'proposed', sources: [{ url: 'https://example.org/a' }] };
  expect(check('data/projects/road.yaml', project, { ...project, sources: [{ ...project.sources[0], archived_url: 'https://web.archive.org/x' }] })).toBe(0);
  expect(check('data/projects/road.yaml', project, { ...project, status: 'completed' })).toBe(1);
  expect(check('data/projects/new.yaml', null, project)).toBe(1);
  expect(check('data/projects/road.yaml', project, null)).toBe(1);
  expect(check('data/state/assembly-seen.json', null, ['https://example.org/a.pdf'])).toBe(0);
});
test('scheduled jobs publish straight to main behind the automated gate', () => {
  for (const name of ['news-daily', 'assembly-weekly', 'links-weekly']) {
    const text = readFileSync('.github/workflows/' + name + '.yml', 'utf8');
    expect(text).not.toMatch(/pull-request/);
    expect(text.indexOf('guard:automated')).toBeGreaterThan(0);
    expect(text.indexOf('guard:automated')).toBeLessThan(text.indexOf('push-data.sh'));
  }
});

import { parseRobots, robotsAllows } from '../scripts/lib/http.ts';
import { classify, parsePrsAttendance, buildPrsCandidate, parseGeminiPdfResponse, candidateFromGeminiMatch } from '../scripts/fetch-assembly.ts';

test('robots.txt respects Allow directives with longest-match precedence', () => {
  const rules = parseRobots('User-agent: *\nDisallow: /\nAllow: /feed\nAllow: /assembly/\nDisallow: /assembly/private');
  expect(robotsAllows(rules, '/')).toBe(false);
  expect(robotsAllows(rules, '/feed')).toBe(true);
  expect(robotsAllows(rules, '/assembly/questions/presentqns.htm')).toBe(true);
  expect(robotsAllows(rules, '/assembly/private/secret.pdf')).toBe(false);
});

test('KLA classifier labels committees, answers, questions, debates, bulletins and LOB', () => {
  expect(classify('https://kla.kar.nic.in/assembly/committeelist.pdf')).toBe('committees');
  expect(classify('https://kla.kar.nic.in/assembly/answers/16assembly/ans02122026.pdf')).toBe('answers');
  expect(classify('https://kla.kar.nic.in/assembly/questions/lasq02122026.pdf')).toBe('questions');
  expect(classify('https://kla.kar.nic.in/assembly/debates/debates21122026.pdf')).toBe('debates');
  expect(classify('https://kla.kar.nic.in/assembly/bulletin/16assembly/bulletin_213_2026.pdf')).toBe('bulletin');
  expect(classify('https://kla.kar.nic.in/assembly/lob/session_int_dec2026_1.pdf')).toBe('session / list of business');
});

test('PRS attendance parser extracts coverage dates and chart percentages', () => {
  const html = `
    <meta name="description" content="Data corresponds to the period from 20-05-2023 to 19-12-2025.">
    <script>function drawChartw0(){var data=google.visualization.arrayToDataTable([["","",{"role":"style"}],["",91.5,"#8562a4"],["",78.2,"#F58D36"]]);}</script>
  `;
  const parsed = parsePrsAttendance(html);
  expect(parsed).toEqual({ from: '2023-05-20', to: '2025-12-19', attendance_pct: 91.5, state_average_pct: 78.2 });
  const candidate = buildPrsCandidate(parsed!, '2026-12-25');
  expect(candidate.suggested_path).toBe('data/record/attendance.yaml');
  expect(candidate.suggested_yaml).toContain('attendance_pct: 91.5');
  expect(candidate.suggested_yaml).toContain('to: 2025-12-19');
});

test('Gemini PDF screening parser strips code fences and formats page-cited YAML drafts', () => {
  const raw = '```json\n{"matches":[{"kind":"question","page":14,"date":"2026-12-08","question_type":"starred","subject_en":"Puttur bypass road","subject_kn":"ಪುತ್ತೂರು ಬೈಪಾಸ್ ರಸ್ತೆ","department":"PWD","summary_en":"Asked about land acquisition status."}]}\n```';
  const [match] = parseGeminiPdfResponse(raw);
  const candidate = candidateFromGeminiMatch(
    { url: 'https://kla.kar.nic.in/assembly/questions/lasq08122026.pdf', label: 'Starred Questions 08/12/2026', page: 'https://kla.kar.nic.in/assembly/questions/presentqns.htm' },
    match,
    '2026-12-25',
  );
  expect(candidate.source.url).toBe('https://kla.kar.nic.in/assembly/questions/lasq08122026.pdf#page=14');
  expect(candidate.suggested_path).toBe('data/record/questions.yaml');
  expect(candidate.suggested_yaml).toContain('Puttur bypass road');
  expect(parseGeminiPdfResponse('{"matches":[]}')).toEqual([]);
});

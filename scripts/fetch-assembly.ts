/**
 * Weekly (daily in session months) Karnataka Legislative Assembly check (brief §6.2).
 * Fetches KLA's live HTML fragment pages (questions, answers, debates, bulletins, list of business,
 * and committees), compares discovered PDFs with data/state/assembly-seen.json, and monitors PRS
 * India's MLA Track page for attendance period updates.
 *
 * When GEMINI_API_KEY is set, newly discovered PDFs (including scanned or legacy Nudi Kannada PDFs)
 * are screened visually via Gemini Flash for mentions of Puttur MLA Ashok Kumar Rai, queueing
 * ready-to-review YAML drafts with exact page citations instead of raw PDF links. Without a key,
 * new PDFs are queued for manual review as before.
 *
 * Flags: --dry-run  --fixture=<html file>  --max-pdfs=<n>
 */
import { join } from 'node:path';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import * as cheerio from 'cheerio';
import YAML from 'yaml';
import { z } from 'zod';
import { DATA, REVIEW, writeAtomic, readJson, readYaml, writeJson, nowIst, today } from './lib/io.ts';
import { parseArgs } from './lib/args.ts';
import { politeFetch, RobotsDisallowed } from './lib/http.ts';
import { appendReview } from './lib/review.ts';
import { logRun, info } from './lib/log.ts';
import { sha1 } from './lib/dedupe.ts';
import { AttendanceFile, type ReviewCandidate } from '../schema/index.ts';

export const KLA_PAGES = [
  'https://kla.kar.nic.in/assembly/assembly.htm',
  'https://kla.kar.nic.in/assembly/questions/presentqns.htm',
  'https://kla.kar.nic.in/assembly/answers/16assembly/16qnwise.htm',
  'https://kla.kar.nic.in/assembly/debates/presentdebates.htm',
  'https://kla.kar.nic.in/assembly/bulletin/16assembly/bulletins.htm',
  'https://kla.kar.nic.in/assembly/lob/presentlob.htm',
  'https://kla.kar.nic.in/assembly/committeelist.htm',
];

export const PRS_URL = 'https://prsindia.org/mlatrack/ashok-kumar-rai';

const STATE = join(DATA, 'state', 'assembly-seen.json');
const MANUAL_CHECKLIST = join(REVIEW, 'assembly-manual.md');
const MAX_PDF_BYTES = 18 * 1024 * 1024; // Gemini inline_data limit is 20 MB

export function extractPdfLinks(html: string, pageUrl: string): Array<{ url: string; label: string }> {
  const $ = cheerio.load(html);
  const out = new Map<string, string>();
  $('a[href]').each((_, a) => {
    const href = $(a).attr('href')!;
    if (!/\.pdf($|\?)/i.test(href)) return;
    try {
      const url = new URL(href, pageUrl).toString().replace(/^http:/, 'https:');
      out.set(url, $(a).text().replace(/\s+/g, ' ').trim() || url.split('/').pop()!);
    } catch { /* ignore bad href */ }
  });
  return [...out].map(([url, label]) => ({ url, label }));
}

export function classify(url: string): string {
  if (/committe|jscreports/i.test(url)) return 'committees';
  if (/session|lob\//i.test(url)) return 'session / list of business';
  if (/bulletin/i.test(url)) return 'bulletin';
  if (/answers\/|16qnwise|\bans/i.test(url)) return 'answers';
  if (/qns|question|ballot|lasq|lausq|lar351/i.test(url)) return 'questions';
  if (/debate/i.test(url)) return 'debates';
  return 'other';
}

export interface PrsAttendance {
  from: string;
  to: string;
  attendance_pct: number | null;
  state_average_pct: number | null;
}

const dmyToIso = (dmy: string) => {
  const [dd, mm, yyyy] = dmy.split('-');
  return `${yyyy}-${mm}-${dd}`;
};

/** Parse coverage period and attendance percentages from PRS India's MLA Track page. */
export function parsePrsAttendance(html: string): PrsAttendance | null {
  const period = html.match(/Data corresponds to the period from\s+(\d{2}-\d{2}-\d{4})\s+to\s+(\d{2}-\d{2}-\d{4})/i);
  if (!period) return null;
  const chart = html.match(/drawChartw0[\s\S]{0,600}arrayToDataTable\(\[\s*\[[^\]]*\],\s*\["[^"]*",\s*([\d.]+)\s*,[^\]]*\],\s*\["[^"]*",\s*([\d.]+)\s*,/i);
  const attendance_pct = chart ? Number(chart[1]) : null;
  const state_average_pct = chart ? Number(chart[2]) : null;
  return {
    from: dmyToIso(period[1]),
    to: dmyToIso(period[2]),
    attendance_pct: Number.isFinite(attendance_pct) ? attendance_pct : null,
    state_average_pct: Number.isFinite(state_average_pct) ? state_average_pct : null,
  };
}

export function buildPrsCandidate(prs: PrsAttendance, accessed = today()): ReviewCandidate {
  const draft = {
    session_name: `16th Assembly, sessions from ${prs.from} to ${prs.to} (aggregate)`,
    from: prs.from,
    to: prs.to,
    ...(prs.attendance_pct != null ? { attendance_pct: prs.attendance_pct } : {}),
    ...(prs.state_average_pct != null ? { state_average_pct: prs.state_average_pct } : {}),
    updated: accessed,
    verified_by: 'unreviewed',
    sources: [{
      url: PRS_URL,
      publisher: 'PRS Legislative Research',
      title: `MLA Track, Ashok Kumar Rai (data ${prs.from} to ${prs.to})`,
      accessed,
      kind: 'other',
    }],
  };
  return {
    id: `prs:attendance:${prs.from}:${prs.to}`,
    kind: 'question',
    found: nowIst(),
    found_by: 'fetch-assembly:prs',
    headline: `Updated PRS attendance data (${prs.from} to ${prs.to})`,
    why: `PRS Legislative Research now covers through ${prs.to}`
      + (prs.attendance_pct != null ? ` (MLA: ${prs.attendance_pct}%` + (prs.state_average_pct != null ? `, state avg: ${prs.state_average_pct}%` : '') + ')' : '')
      + '. Review and append to data/record/attendance.yaml.',
    source: {
      url: PRS_URL,
      publisher: 'PRS Legislative Research',
      title: `MLA Track, Ashok Kumar Rai (${prs.from} to ${prs.to})`,
      accessed,
      kind: 'other',
    },
    suggested_path: 'data/record/attendance.yaml',
    suggested_yaml: YAML.stringify([draft]).trim(),
    status: 'unverified',
  };
}

const GeminiMatch = z.object({
  kind: z.enum(['question', 'answer', 'debate', 'committee', 'session']),
  page: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  question_type: z.enum(['starred', 'unstarred', 'unknown']).optional(),
  subject_en: z.string().min(1),
  subject_kn: z.string().min(1).optional(),
  department: z.string().min(1).optional(),
  summary_en: z.string().min(1).optional(),
  quote: z.string().min(1).optional(),
});
const GeminiPdfOutput = z.object({ matches: z.array(GeminiMatch) });
export type GeminiPdfMatch = z.infer<typeof GeminiMatch>;

export function parseGeminiPdfResponse(rawText: string): GeminiPdfMatch[] {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const parsed = GeminiPdfOutput.parse(JSON.parse(cleaned));
  return parsed.matches;
}

export function candidateFromGeminiMatch(
  doc: { url: string; label: string; page: string },
  match: GeminiPdfMatch,
  accessed = today(),
): ReviewCandidate {
  const pageUrl = `${doc.url}#page=${match.page}`;
  const source = {
    url: pageUrl,
    publisher: 'Karnataka Legislative Assembly',
    title: `${doc.label}, PDF p. ${match.page}`,
    ...(match.date ? { published: match.date } : {}),
    accessed,
    kind: 'assembly' as const,
  };
  let suggested_path = 'data/record/questions.yaml';
  let draft: Record<string, unknown>;
  if (match.kind === 'debate') {
    suggested_path = 'data/record/debates.yaml';
    draft = {
      date: match.date ?? accessed,
      session: '16th Assembly',
      subject: { en: match.subject_en, ...(match.subject_kn ? { kn: match.subject_kn } : {}) },
      topic: 'other',
      ...(match.summary_en ? { summary: { en: match.summary_en } } : {}),
      updated: accessed,
      verified_by: 'unreviewed',
      sources: [source],
    };
  } else if (match.kind === 'committee') {
    suggested_path = 'data/record/committees.yaml';
    draft = {
      name: { en: match.subject_en, ...(match.subject_kn ? { kn: match.subject_kn } : {}) },
      role: 'Member',
      updated: accessed,
      verified_by: 'unreviewed',
      sources: [source],
    };
  } else {
    draft = {
      date: match.date ?? accessed,
      session: '16th Assembly',
      type: match.question_type ?? 'unknown',
      subject: { en: match.subject_en, ...(match.subject_kn ? { kn: match.subject_kn } : {}) },
      ...(match.department ? { department: match.department } : {}),
      topic: 'other',
      updated: accessed,
      verified_by: 'unreviewed',
      sources: [source],
    };
  }
  return {
    id: `kla:${sha1(`${pageUrl}:${match.kind}:${match.subject_en}`)}`,
    kind: match.kind === 'session' ? 'event' : 'question',
    found: nowIst(),
    found_by: 'fetch-assembly:gemini',
    headline: `KLA ${match.kind} (p. ${match.page}): ${match.subject_en}`,
    why: `${match.summary_en ?? `Matched Puttur MLA in ${doc.label} (p. ${match.page}).`} Verify against the PDF before committing.`,
    ...(match.quote ? { quote: match.quote } : {}),
    source,
    suggested_path,
    suggested_yaml: YAML.stringify([draft]).trim(),
    status: 'unverified',
  };
}

async function screenPdfWithGemini(
  doc: { url: string; label: string; page: string },
  apiKey: string,
  model: string,
): Promise<GeminiPdfMatch[] | null> {
  const res = await politeFetch(doc.url, { timeoutMs: 45_000 });
  if (!res.ok) throw new Error(`PDF HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > MAX_PDF_BYTES) {
    await res.body?.cancel();
    info(`PDF too large for inline screening (${Math.round(len / 1e6)}MB): ${doc.url}`);
    return null;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > MAX_PDF_BYTES) return null;

  const prompt = [
    'Inspect this Karnataka Legislative Assembly PDF (which may be in Unicode Kannada, legacy Nudi Kannada font, or English).',
    'Find ONLY entries that explicitly mention Puttur MLA Ashok Kumar Rai (ಅಶೋಕ್ ಕುಮಾರ್ ರೈ / ಅಶೋಕ ಕುಮಾರ್ ರೈ / ಪುತ್ತೂರು / Constituency 206).',
    'Do not guess or include other MLAs or other constituencies.',
    'Return strict JSON with shape {"matches":[{"kind":"question"|"answer"|"debate"|"committee"|"session","page":1,"date":"YYYY-MM-DD","question_type":"starred"|"unstarred"|"unknown","subject_en":"...","subject_kn":"...","department":"...","summary_en":"...","quote":"..."}]}.',
    'If there are no mentions of Ashok Kumar Rai or Puttur, return {"matches":[]}.',
  ].join(' ');

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const gRes = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      contents: [{
        parts: [
          { inline_data: { mime_type: 'application/pdf', data: buf.toString('base64') } },
          { text: prompt },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0 },
    }),
  });
  if (!gRes.ok) throw new Error(`Gemini returned HTTP ${gRes.status}`);
  const data = await gRes.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  if (!text) return null;
  return parseGeminiPdfResponse(text);
}

async function checkPrsAttendance(): Promise<{ checked: boolean; updated: boolean; candidate: ReviewCandidate | null; latestTo: string | null }> {
  const attendancePath = join(DATA, 'record', 'attendance.yaml');
  const existing = AttendanceFile.parse(readYaml(attendancePath));
  const currentTo = existing.items.map((i) => i.to).sort().at(-1) ?? '';
  try {
    const res = await politeFetch(PRS_URL, { retries: 1 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = parsePrsAttendance(await res.text());
    if (!parsed) {
      info(`PRS attendance page parsed no period string: ${PRS_URL}`);
      return { checked: true, updated: false, candidate: null, latestTo: null };
    }
    if (!currentTo || parsed.to > currentTo) {
      return { checked: true, updated: true, candidate: buildPrsCandidate(parsed), latestTo: parsed.to };
    }
    return { checked: true, updated: false, candidate: null, latestTo: parsed.to };
  } catch (e) {
    info(`PRS check failed: ${(e as Error).message}`);
    return { checked: false, updated: false, candidate: null, latestTo: null };
  }
}

async function main() {
  const args = parseArgs();
  const seen = new Set(readJson<string[]>(STATE, []));
  const firstRun = seen.size === 0;
  const fixture = args.values.get('fixture');
  const maxPdfs = Math.max(0, Number(args.values.get('max-pdfs') ?? 5));
  const geminiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  const geminiModel = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';

  const found: Array<{ url: string; label: string; page: string }> = [];
  const seenInRun = new Set<string>();
  let failed = 0;
  let blocked = 0;

  for (const page of fixture ? [KLA_PAGES[0]] : KLA_PAGES) {
    try {
      const html = fixture
        ? readFileSync(fixture, 'utf8')
        : await (async () => {
            const r = await politeFetch(page);
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return r.text();
          })();
      for (const l of extractPdfLinks(html, page)) {
        if (seenInRun.has(l.url)) continue;
        seenInRun.add(l.url);
        found.push({ ...l, page });
      }
    } catch (e) {
      if (e instanceof RobotsDisallowed) blocked++;
      else failed++;
      info(`page failed ${page}: ${(e as Error).message}`);
    }
  }

  if (blocked) {
    const checklist = [
      '## Manual KLA review',
      '',
      'Check the latest session bulletin, question lists, answers, proceedings and committees for the Puttur MLA.',
      '',
      ...KLA_PAGES.map((url) => `- <${url}>`),
    ].join('\n') + '\n';
    if (!args.dryRun) writeAtomic(MANUAL_CHECKLIST, checklist);
    console.log(checklist);
  } else if (!args.dryRun && existsSync(MANUAL_CHECKLIST)) {
    unlinkSync(MANUAL_CHECKLIST);
  }

  const fresh = found.filter((f) => !seen.has(f.url));
  const candidates: ReviewCandidate[] = [];
  let screenedPdfs = 0;
  let geminiMatches = 0;

  // On the very first run everything is "new"; record it as the baseline instead of flooding the review queue.
  if (!firstRun) {
    for (const f of fresh) {
      if (!fixture && geminiKey && screenedPdfs < maxPdfs) {
        try {
          screenedPdfs++;
          const matches = await screenPdfWithGemini(f, geminiKey, geminiModel);
          if (matches !== null) {
            for (const m of matches) {
              candidates.push(candidateFromGeminiMatch(f, m));
              geminiMatches++;
            }
            continue;
          }
        } catch (e) {
          info(`Gemini PDF screening failed for ${f.url}: ${(e as Error).message}`);
        }
      }
      candidates.push({
        id: `kla:${sha1(f.url)}`,
        kind: 'question',
        found: nowIst(),
        found_by: 'fetch-assembly',
        headline: `New KLA document (${classify(f.url)}): ${f.label}`,
        why: `Newly linked from ${f.page}. Check for session dates, or questions/debates/committees for the Puttur MLA (Ashok Kumar Rai, ಅಶೋಕ್ ಕುಮಾರ್ ರೈ).`,
        source: { url: f.url, publisher: 'Karnataka Legislative Assembly', title: f.label, accessed: today(), kind: 'assembly' },
        status: 'unverified',
      });
    }
  }

  const prs = fixture ? { checked: false, updated: false, candidate: null, latestTo: null } : await checkPrsAttendance();
  if (prs.candidate) candidates.push(prs.candidate);

  const added = appendReview('questions', candidates, args.dryRun);
  if (!args.dryRun && found.length) writeJson(STATE, [...new Set([...seen, ...found.map((f) => f.url)])].sort());

  logRun('fetch-assembly', {
    dry_run: args.dryRun,
    pages_checked: fixture ? 1 : KLA_PAGES.length,
    pdfs_linked: found.length,
    new_documents: fresh.length,
    baseline_run: firstRun,
    pdfs_screened: screenedPdfs,
    gemini_matches: geminiMatches,
    prs_checked: prs.checked,
    prs_latest_to: prs.latestTo,
    prs_updated: prs.updated,
    queued: added,
    pages_failed: failed,
    pages_blocked: blocked,
  });

  if (failed === (fixture ? 1 : KLA_PAGES.length)) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });

/**
 * Rule-based detection of *new development works* in news items, so new projects reach the site quickly.
 * Output is always a review candidate (never published directly). The LLM step (extract-candidates.ts)
 * can add richer candidates when ANTHROPIC_API_KEY is set; this works without it.
 */
import YAML from 'yaml';
import { containsMarker, normalizeText, tokens } from './kannada.ts';
import { sha1 } from './dedupe.ts';

export type Stage = 'proposed' | 'announced' | 'sanctioned' | 'tendered' | 'work_started' | 'completed' | 'inaugurated';

const STAGE_WORDS: Array<[Stage, string[]]> = [
  ['inaugurated', ['inaugurated', 'inaugurates', 'inauguration', 'opened', 'dedicated to the public', 'ಉದ್ಘಾಟನೆ', 'ಉದ್ಘಾಟಿಸಿದರು', 'ಲೋಕಾರ್ಪಣೆ']],
  ['work_started', ['foundation stone', 'laid the foundation', 'bhoomi puja', 'groundbreaking', 'work begins', 'work starts', 'ಶಂಕುಸ್ಥಾಪನೆ', 'ಗುದ್ದಲಿ ಪೂಜೆ', 'ಭೂಮಿ ಪೂಜೆ', 'ಕಾಮಗಾರಿ ಆರಂಭ']],
  ['completed', ['completed', 'ಪೂರ್ಣಗೊಂಡ', 'ಪೂರ್ಣ']],
  ['tendered', ['tender', 'ಟೆಂಡರ್']],
  ['sanctioned', ['sanctioned', 'sanction', 'approved', 'approval', 'nod', 'released', 'grant of', 'ಮಂಜೂರು', 'ಅನುದಾನ', 'ಬಿಡುಗಡೆ', 'ಅನುಮೋದನೆ']],
  ['proposed', ['proposes', 'proposed', 'proposal', 'sought', 'seeks', 'urges', 'demand', 'ಪ್ರಸ್ತಾವನೆ', 'ಮನವಿ', 'ಒತ್ತಾಯ']],
  ['announced', ['announced', 'announces', 'will be built', 'to get', 'ಘೋಷಣೆ', 'ನಿರ್ಮಾಣ']],
];

const WORK_WORDS = ['road', 'bridge', 'hospital', 'college', 'school', 'building', 'water', 'project', 'works', 'track', 'hostel', 'bus stand', 'drain', 'park', 'stadium', 'flyover', 'tank', 'canal', 'scheme',
  'ರಸ್ತೆ', 'ಸೇತುವೆ', 'ಆಸ್ಪತ್ರೆ', 'ಕಾಲೇಜು', 'ಶಾಲೆ', 'ಕಟ್ಟಡ', 'ನೀರು', 'ಯೋಜನೆ', 'ಕಾಮಗಾರಿ', 'ಹಾಸ್ಟೆಲ್', 'ಬಸ್ ನಿಲ್ದಾಣ', 'ಚರಂಡಿ', 'ಕ್ರೀಡಾಂಗಣ'];

export interface Money { inr: number; text: string }

/** "Rs 1,010 crore", "₹8 crore", "Rs 50 lakh", "₹ 2.5 Cr", "10 ಕೋಟಿ", "50 ಲಕ್ಷ" → INR. Largest amount wins. */
export function extractMoney(text: string): Money | null {
  const re = /(?:rs\.?|₹|inr)?\s*([\d,]+(?:\.\d+)?)\s*(crore|cr\b|lakh|lakhs|lac|ಕೋಟಿ|ಲಕ್ಷ)/gi;
  let best: Money | null = null;
  for (const m of text.matchAll(re)) {
    const n = parseFloat(m[1].replace(/,/g, ''));
    if (!isFinite(n)) continue;
    const unit = m[2].toLowerCase();
    const inr = Math.round(n * (/crore|cr|ಕೋಟಿ/.test(unit) ? 1e7 : 1e5));
    if (!best || inr > best.inr) best = { inr, text: m[0].trim() };
  }
  return best;
}

export function detectStage(text: string): Stage | null {
  for (const [stage, words] of STAGE_WORDS) if (words.some((w) => containsMarker(text, w))) return stage;
  return null;
}

export function looksLikeWork(text: string): boolean {
  return WORK_WORDS.some((w) => containsMarker(text, w));
}

export const CATEGORY_WORDS: Record<string, string[]> = {
  roads: ['road', 'highway', 'bridge', 'flyover', 'ರಸ್ತೆ', 'ಸೇತುವೆ'],
  water: ['water', 'drinking', 'pipeline', 'tank', 'canal', 'ನೀರು'],
  health: ['hospital', 'medical', 'health', 'ayush', 'ಆಸ್ಪತ್ರೆ', 'ವೈದ್ಯಕೀಯ'],
  education: ['school', 'college', 'hostel', 'students', 'ಶಾಲೆ', 'ಕಾಲೇಜು'],
  transport: ['bus', 'ksrtc', 'rto', 'railway', 'ಬಸ್'],
  agriculture: ['farmer', 'arecanut', 'krishi', 'ರೈತ', 'ಅಡಿಕೆ'],
  power: ['power', 'electricity', 'substation', 'streetlight', 'ವಿದ್ಯುತ್'],
  culture: ['temple', 'kambala', 'bhavan', 'ದೇವಸ್ಥಾನ', 'ದೇವಳ', 'ಭವನ'],
  governance: ['police', 'court', 'office', 'ಪೊಲೀಸ್', 'ಕಚೇರಿ'],
};
export function guessCategory(text: string): string {
  for (const [cat, words] of Object.entries(CATEGORY_WORDS)) if (words.some((w) => containsMarker(text, w))) return cat;
  return 'other';
}

export function slugify(s: string): string {
  const latin = normalizeText(s).replace(/[^a-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 8).join('-');
  return latin || `project-${sha1(s).slice(0, 8)}`;
}

export interface KnownProject { slug: string; title: { en: string; kn?: string }; location: { name: string } }

/** Best existing project match by token overlap (title + location). */
export function matchProject(text: string, projects: KnownProject[]): { slug: string; score: number } | null {
  const T = new Set(tokens(text));
  let best: { slug: string; score: number } | null = null;
  for (const p of projects) {
    const P = tokens(`${p.title.en} ${p.title.kn ?? ''} ${p.location.name}`).filter((t) => !['puttur', 'ಪುತ್ತೂರು', 'and', 'the', 'for', 'of'].includes(t));
    if (!P.length) continue;
    const hit = P.filter((t) => T.has(t)).length / P.length;
    if (!best || hit > best.score) best = { slug: p.slug, score: hit };
  }
  return best && best.score >= 0.34 ? best : null;
}

const STATUS_FOR: Record<Stage, string> = { proposed: 'proposed', announced: 'announced', sanctioned: 'sanctioned', tendered: 'tendered', work_started: 'in_progress', completed: 'completed', inaugurated: 'completed' };

export interface NewsLike { id: string; title: string; url: string; canonical_url: string; publisher: string; published: string; excerpt?: string; lang: 'en' | 'kn' }

export interface ProjectSignal {
  kind: 'project' | 'project_milestone';
  stage: Stage;
  money: Money | null;
  match: { slug: string; score: number } | null;
  suggested_yaml: string;
  suggested_path: string;
  why: string;
}

/** Returns a candidate if the item reads like a development work being proposed/announced/sanctioned/started/opened. */
export function detectProjectSignal(item: NewsLike, projects: KnownProject[], accessed: string): ProjectSignal | null {
  const text = `${item.title}. ${item.excerpt ?? ''}`;
  const stage = detectStage(text);
  if (!stage || !looksLikeWork(text)) return null;
  const money = extractMoney(text);
  const match = matchProject(text, projects);
  const date = item.published.slice(0, 10);
  const source = { url: item.canonical_url, publisher: item.publisher, title: item.title, published: item.published, accessed, kind: 'news' };
  const milestone = { stage, date, note: `CHECK: summarise what the article says. Detected from headline: "${item.title}"`, basis: 'news_report', sources: [source] };
  const why = `stage "${stage}"${money ? `, amount ${money.text}` : ''}${match ? `, matches existing project ${match.slug} (${Math.round(match.score * 100)}%)` : ', no matching project'}`;
  if (match) {
    return { kind: 'project_milestone', stage, money, match, why, suggested_path: `data/projects/${match.slug}.yaml (append to milestones:)`, suggested_yaml: YAML.stringify([milestone]) };
  }
  const slug = slugify(item.lang === 'en' ? item.title : `${item.title}`);
  const draft = {
    slug,
    title: item.lang === 'en' ? { en: `CHECK: ${item.title}` } : { en: 'CHECK: English title needed', kn: item.title },
    category: guessCategory(text),
    location: { name: 'CHECK: location' },
    status: STATUS_FOR[stage],
    ...(money ? { budget_inr: money.inr, budget_basis: 'news_report' } : {}),
    funding: 'unknown',
    mla_role: stage === 'inaugurated' ? 'inaugurated' : stage === 'work_started' ? 'laid_foundation' : stage === 'proposed' ? 'proposed' : 'announced',
    milestones: [milestone],
    sources: [source],
    updated: accessed,
    verified_by: 'unreviewed',
  };
  return { kind: 'project', stage, money, match: null, why, suggested_path: `data/projects/${slug}.yaml`, suggested_yaml: YAML.stringify(draft) };
}

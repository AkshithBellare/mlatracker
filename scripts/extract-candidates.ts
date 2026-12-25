import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ROOT, REVIEW, readJson, writeJson, nowIst } from './lib/io.ts';
import { appendReview } from './lib/review.ts';
import { parseArgs } from './lib/args.ts';
import { logRun } from './lib/log.ts';
import { loadExistingNews } from './fetch-news.ts';
import YAML from 'yaml';

const kinds = { project_milestone: 'projects', event: 'events', promise_update: 'promises' } as const;
const claims = z.array(z.object({
  kind: z.enum(['project_milestone', 'event', 'promise_update']),
  claim: z.string().trim().min(1), quote: z.string().trim().min(1),
}).strict());
export function parseClaims(json: string, excerpt: string) {
  const cleaned = json.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const parsed = claims.parse(JSON.parse(cleaned));
  if (parsed.some(c => !excerpt.includes(c.quote))) throw new Error('Quote absent from excerpt');
  return parsed;
}

async function runModel(prompt: string, text: string): Promise<string> {
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();
  const anthropicModel = process.env.EXTRACTION_MODEL?.trim();
  if (anthropicKey && anthropicModel) {
    const client = new Anthropic();
    const result = await client.messages.create({ model: anthropicModel, max_tokens: 1500, system: prompt, messages: [{ role: 'user', content: text }] });
    return result.content.flatMap(c => c.type === 'text' ? [c.text] : []).join('');
  }
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const geminiModel = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiKey!)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(45_000),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: prompt }] },
      contents: [{ parts: [{ text }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini returned HTTP ${res.status}`);
  const data = await res.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  return data.candidates?.[0]?.content?.parts?.map(p => p.text ?? '').join('') ?? '[]';
}

async function main() {
  const hasAnthropic = Boolean(process.env.EXTRACTION_MODEL?.trim() && process.env.ANTHROPIC_API_KEY?.trim());
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  if (parseArgs().dryRun || (!hasAnthropic && !hasGemini)) {
    logRun('extract-candidates', { skipped: true, added: 0 }); return;
  }
  const prompt = readFileSync(join(ROOT, 'scripts/prompts/extract.md'), 'utf8');
  const path = join(REVIEW, 'extracted-ids.txt');
  const processed = new Set(readJson<string[]>(path, []));
  let added = 0;
  for (const item of loadExistingNews()) {
    const sourceText = item.excerpt?.trim() || item.title.trim();
    if (!sourceText || item.confidence < 0.7 || processed.has(item.id)) continue;
    try {
      const json = await runModel(prompt, sourceText);
      for (const [index, claim] of parseClaims(json, sourceText).entries()) {
        added += appendReview(kinds[claim.kind], [{ id: `extract:${item.id}:${index}`, kind: claim.kind,
          headline: claim.claim, why: 'Verify the quotation and attribution in the linked report.',
          found: nowIst(), found_by: 'extract-candidates', source: item.sources[0], quote: claim.quote,
          suggested_yaml: YAML.stringify({ note: claim.claim, sources: item.sources }), status: 'unverified' }], false);
      }
      processed.add(item.id);
      writeJson(path, [...processed]);
    } catch { /* skip bad extraction without aborting remaining items */ }
  }
  logRun('extract-candidates', { added, processed: processed.size });
}
if (import.meta.url === `file://${process.argv[1]}`) await main();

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
  const parsed = claims.parse(JSON.parse(json));
  if (parsed.some(c => !excerpt.includes(c.quote))) throw new Error('Quote absent from excerpt');
  return parsed;
}
async function main() {
  const model = process.env.EXTRACTION_MODEL;
  if (parseArgs().dryRun || !model || !process.env.ANTHROPIC_API_KEY) {
    logRun('extract-candidates', { skipped: true, added: 0 }); return;
  }
  const client = new Anthropic();
  const prompt = readFileSync(join(ROOT, 'scripts/prompts/extract.md'), 'utf8');
  const path = join(REVIEW, 'extracted-ids.txt');
  const processed = new Set(readJson<string[]>(path, []));
  let added = 0;
  for (const item of loadExistingNews()) {
    if (!item.excerpt || item.confidence < 0.7 || processed.has(item.id)) continue;
    const result = await client.messages.create({ model, max_tokens: 1500, system: prompt, messages: [{ role: 'user', content: item.excerpt }] });
    const json = result.content.flatMap(c => c.type === 'text' ? [c.text] : []).join('');
    for (const [index, claim] of parseClaims(json, item.excerpt).entries()) {
      added += appendReview(kinds[claim.kind], [{ id: `extract:${item.id}:${index}`, kind: claim.kind,
        headline: claim.claim, why: 'Verify the quotation and attribution in the linked report.',
        found: nowIst(), found_by: 'extract-candidates', source: item.sources[0], quote: claim.quote,
        suggested_yaml: YAML.stringify({ note: claim.claim, sources: item.sources }), status: 'unverified' }], false);
    }
    processed.add(item.id);
    writeJson(path, [...processed]);
  }
  logRun('extract-candidates', { added, processed: processed.size });
}
if (import.meta.url === `file://${process.argv[1]}`) await main();

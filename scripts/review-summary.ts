/**
 * Print the review queue. Flags:
 *  --new         only candidates that are not in the queue at HEAD
 *  --out=<file>  write the summary there (only when there is something to report) instead of stdout
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { REVIEW_FILES, loadReview, type ReviewKey } from './lib/review.ts';
import { ROOT } from './lib/io.ts';
import { parseArgs } from './lib/args.ts';
import { logRun } from './lib/log.ts';

const args = parseArgs();
function queuedAtHead(key: ReviewKey): Set<string> {
  const file = `review/${REVIEW_FILES[key]}`;
  if (!execFileSync('git', ['ls-tree', 'HEAD', '--', file], { cwd: ROOT, encoding: 'utf8' })) return new Set();
  const { items } = JSON.parse(execFileSync('git', ['show', `HEAD:${file}`], { cwd: ROOT, encoding: 'utf8' })) as { items: Array<{ id: string }> };
  return new Set(items.map((item) => item.id));
}
const sections: string[] = [];
for (const key of Object.keys(REVIEW_FILES) as ReviewKey[]) {
  const known = args.flags.has('new') ? queuedAtHead(key) : new Set<string>();
  for (const candidate of loadReview(key)) {
    if (known.has(candidate.id)) continue;
    sections.push(`## ${candidate.headline}\n\n${candidate.why}\n\nSource: <${candidate.source.url}>\n`
      + (candidate.suggested_yaml ? `\n~~~~yaml\n${candidate.suggested_yaml}\n~~~~\n` : ''));
  }
}
const out = args.values.get('out');
if (out) {
  // Publisher text must not notify GitHub users, and an issue body is limited to 65,536 characters.
  if (sections.length) writeFileSync(out, sections.join('\n').replace(/@/g, '@\u200b').slice(0, 60_000));
} else if (sections.length) console.log(sections.join('\n'));
logRun('review-summary', { candidates: sections.length });

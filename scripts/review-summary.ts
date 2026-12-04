import { REVIEW_FILES, loadReview, type ReviewKey } from './lib/review.ts';
import { logRun } from './lib/log.ts';

let count = 0;
for (const key of Object.keys(REVIEW_FILES) as ReviewKey[]) {
  for (const candidate of loadReview(key)) {
    count++;
    console.log(`## ${candidate.headline}\n\n${candidate.why}\n\nSource: <${candidate.source.url}>\n`);
    if (candidate.suggested_yaml) console.log('~~~~yaml\n' + candidate.suggested_yaml + '\n~~~~');
  }
}
logRun('review-summary', { candidates: count });

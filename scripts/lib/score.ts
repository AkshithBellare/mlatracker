import { containsMarker } from './kannada.ts';

export interface ScoreConfig { name_markers: string[]; positive_markers: string[]; negative_markers: string[] }

export interface Score { confidence: number; reasons: string[]; drop: boolean }

/**
 * Confidence that a news item is about *this* MLA.
 * - name + positive marker → ≥ 0.75   - name only → 0.45   - no name → 0.15 (needs positive marker to reach review)
 * - any negative marker → drop        - whitelisted local publisher → +0.1   - "Puttur MLA" phrase → counts as name
 */
export function scoreItem(text: string, cfg: ScoreConfig, opts: { localPublisher?: boolean } = {}): Score {
  const reasons: string[] = [];
  const neg = cfg.negative_markers.find((m) => containsMarker(text, m));
  if (neg) return { confidence: 0, reasons: [`negative marker "${neg}"`], drop: true };
  const name = cfg.name_markers.find((m) => containsMarker(text, m)) ?? (/(puttur|ಪುತ್ತೂರು)\s*(mla|ಶಾಸಕ)/i.test(text) ? 'Puttur MLA' : undefined);
  const positives = cfg.positive_markers.filter((m) => containsMarker(text, m));
  let c: number;
  if (name && positives.length) {
    c = 0.75 + Math.min(0.15, (positives.length - 1) * 0.05);
    reasons.push(`name "${name}"`, `positive: ${positives.join(', ')}`);
  } else if (name) {
    c = 0.45;
    reasons.push(`name "${name}" only`);
  } else {
    c = positives.length ? 0.2 : 0.05;
    reasons.push('no name marker');
  }
  if (opts.localPublisher && name) {
    c += 0.1;
    reasons.push('local publisher');
  }
  return { confidence: Math.min(1, Math.round(c * 100) / 100), reasons, drop: false };
}

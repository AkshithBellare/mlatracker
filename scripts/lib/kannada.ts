/**
 * Kannada-aware text normalisation for dedupe and keyword matching.
 * - removes zero-width joiners/non-joiners (ಅಶೋಕ್‌ vs ಅಶೋಕ್ are the same word)
 * - folds the nukta and common vowel-sign variants used inconsistently online
 * - strips punctuation in both scripts, lowercases Latin, collapses whitespace
 */
const ZW = /[​-‍⁠﻿]/g;
const PUNCT = /[\p{P}\p{S}]+/gu;

export function normalizeText(s: string): string {
  return s
    .normalize('NFC')
    .replace(ZW, '')
    .replace(/಼/g, '') // nukta
    .replace(/ೕ|ೖ/g, '') // length marks
    .toLowerCase()
    .replace(PUNCT, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokens(s: string): string[] {
  return normalizeText(s).split(' ').filter((t) => t.length > 1);
}

export function hasKannada(s: string): boolean {
  return /[ಀ-೿]/.test(s);
}

/** Does `text` contain `marker` as a whole word/phrase, after normalisation? */
export function containsMarker(text: string, marker: string): boolean {
  const t = ` ${normalizeText(text)} `;
  const m = normalizeText(marker);
  if (!m) return false;
  if (hasKannada(m)) return t.includes(m); // Kannada words take case suffixes: ಪುತ್ತೂರಿನ, so match as prefix
  return t.includes(` ${m} `) || t.includes(` ${m}s `) || t.includes(` ${m}'s `);
}

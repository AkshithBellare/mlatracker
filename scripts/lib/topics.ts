import { containsMarker } from './kannada.ts';

export interface TopicDef { id: string; en: string[]; kn: string[] }

export function tagTopics(text: string, topics: TopicDef[]): string[] {
  return topics.filter((t) => [...t.en, ...t.kn].some((k) => containsMarker(text, k))).map((t) => t.id);
}

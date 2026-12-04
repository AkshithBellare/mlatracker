import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DATA = join(ROOT, 'data');
export const REVIEW = join(ROOT, 'review');
export const API = join(ROOT, 'api', 'v1');
export const rel = (p: string) => relative(ROOT, p);

export function readYaml<T = unknown>(path: string): T {
  return YAML.parse(readFileSync(path, 'utf8')) as T;
}
export function readJson<T = unknown>(path: string, fallback?: T): T {
  if (!existsSync(path)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`missing ${rel(path)}`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}
/** Write via a temp file + rename so a crash never leaves half a file. */
export function writeAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}
export function writeJson(path: string, value: unknown, pretty = true): void {
  writeAtomic(path, JSON.stringify(value, null, pretty ? 2 : 0) + '\n');
}
export function listFiles(dir: string, ext: RegExp = /\.ya?ml$/): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, ext));
    else if (ext.test(name)) out.push(p);
  }
  return out;
}
export function today(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}
/** Current time as YYYY-MM-DDTHH:MM:SS+05:30. */
export function nowIst(d = new Date()): string {
  return toIst(d);
}
export function toIst(d: Date): string {
  const ist = new Date(d.getTime() + 330 * 60_000);
  return ist.toISOString().slice(0, 19) + '+05:30';
}

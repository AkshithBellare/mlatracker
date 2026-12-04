/** Load and schema-check everything in data/. Shared by validate.ts and build-api.ts. */
import { join, basename } from 'node:path';
import { existsSync } from 'node:fs';
import { DATA, listFiles, readJson, readYaml, rel } from './io.ts';
import * as S from '../../schema/index.ts';
import type { z } from 'zod';

export interface Loaded {
  profile: z.infer<typeof S.Profile>;
  office: z.infer<typeof S.Office>;
  elections: z.infer<typeof S.Election>[];
  affidavits: z.infer<typeof S.Affidavit>[];
  projects: z.infer<typeof S.Project>[];
  promises: z.infer<typeof S.PromiseRecord>[];
  events: z.infer<typeof S.EventRecord>[];
  facts: z.infer<typeof S.Fact>[];
  news: z.infer<typeof S.NewsItem>[];
  record: {
    attendance: z.infer<typeof S.AttendanceFile>;
    questions: z.infer<typeof S.QuestionsFile>;
    debates: z.infer<typeof S.DebatesFile>;
    lad_fund: z.infer<typeof S.LadFundFile>;
    committees: z.infer<typeof S.CommitteesFile>;
  };
  corrections: z.infer<typeof S.CorrectionsFile>;
  sources: z.infer<typeof S.SourcesConfig>;
  /** file path for each record, for error messages */
  files: Map<unknown, string>;
}

export interface LoadError { file: string; message: string }

export function loadAll(dataDir = DATA): { data: Loaded; errors: LoadError[] } {
  const errors: LoadError[] = [];
  const files = new Map<unknown, string>();
  function parse<T extends z.ZodTypeAny>(schema: T, path: string, raw?: unknown): z.infer<T> | undefined {
    try {
      const value = raw ?? (path.endsWith('.json') ? readJson(path) : readYaml(path));
      const r = schema.safeParse(value);
      if (!r.success) {
        for (const i of r.error.issues) errors.push({ file: rel(path), message: `${i.path.join('.') || '(root)'}: ${i.message}` });
        return undefined;
      }
      if (r.data && typeof r.data === 'object') files.set(r.data, rel(path));
      return r.data;
    } catch (e) {
      errors.push({ file: rel(path), message: (e as Error).message });
      return undefined;
    }
  }
  const many = <T extends z.ZodTypeAny>(schema: T, dir: string) =>
    listFiles(join(dataDir, dir)).map((f) => parse(schema, f)).filter((x): x is z.infer<T> => x !== undefined);
  const electionsRaw = readYaml<{ elections: unknown[] }>(join(dataDir, 'elections.yaml'));
  const recordFile = <T extends z.ZodTypeAny>(schema: T, name: string) => parse(schema, join(dataDir, 'record', name)) ?? { available: false, items: [] };
  const data: Loaded = {
    profile: parse(S.Profile, join(dataDir, 'profile.yaml'))!,
    office: parse(S.Office, join(dataDir, 'office.yaml'))!,
    elections: (electionsRaw?.elections ?? []).map((e, i) => parse(S.Election, `${join(dataDir, 'elections.yaml')}#${i}`, e)).filter(Boolean) as Loaded['elections'],
    affidavits: many(S.Affidavit, 'affidavits'),
    projects: many(S.Project, 'projects'),
    promises: many(S.PromiseRecord, 'promises'),
    events: many(S.EventRecord, 'events'),
    facts: many(S.Fact, 'facts'),
    news: listFiles(join(dataDir, 'news'), /\.json$/).flatMap((f) => {
      const arr = readJson<unknown[]>(f);
      return arr.map((n, i) => parse(S.NewsItem, `${f}#${i}`, n)).filter(Boolean) as Loaded['news'];
    }),
    record: {
      attendance: recordFile(S.AttendanceFile, 'attendance.yaml'),
      questions: recordFile(S.QuestionsFile, 'questions.yaml'),
      debates: recordFile(S.DebatesFile, 'debates.yaml'),
      lad_fund: recordFile(S.LadFundFile, 'lad-fund.yaml'),
      committees: recordFile(S.CommitteesFile, 'committees.yaml'),
    },
    corrections: parse(S.CorrectionsFile, join(dataDir, 'corrections.yaml')) ?? { corrections: [] },
    sources: parse(S.SourcesConfig, join(dataDir, 'config', 'sources.yaml')) ?? { publishers: [] },
    files,
  };
  for (const cfg of [['news-queries.yaml', S.NewsQueries], ['topics.yaml', S.TopicsConfig], ['places.yaml', S.PlacesConfig], ['assembly.yaml', S.AssemblyConfig]] as const) {
    const p = join(dataDir, 'config', cfg[0]);
    if (existsSync(p)) parse(cfg[1] as z.ZodTypeAny, p);
  }
  // filename conventions
  for (const p of data.projects) if (basename(files.get(p) ?? '', '.yaml') !== p.slug) errors.push({ file: files.get(p)!, message: `file name must be <slug>.yaml (${p.slug})` });
  for (const e of data.events) if (basename(files.get(e) ?? '', '.yaml') !== e.slug) errors.push({ file: files.get(e)!, message: `file name must be <slug>.yaml (${e.slug})` });
  for (const p of data.promises) if (basename(files.get(p) ?? '', '.yaml') !== p.id) errors.push({ file: files.get(p)!, message: `file name must be <id>.yaml (${p.id})` });
  return { data, errors };
}

/** Every Source object anywhere inside a value, with a JSON-path-ish location. */
export function collectSources(value: unknown, path = ''): Array<{ source: S.Source; at: string }> {
  const out: Array<{ source: S.Source; at: string }> = [];
  const walk = (v: unknown, p: string) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.url === 'string' && typeof o.publisher === 'string' && typeof o.accessed === 'string' && typeof o.kind === 'string') out.push({ source: o as unknown as S.Source, at: p });
      for (const [k, x] of Object.entries(o)) walk(x, p ? `${p}.${k}` : k);
    }
  };
  walk(value, path);
  return out;
}

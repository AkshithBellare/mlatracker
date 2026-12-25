/**
 * For every source URL in data/ without archived_url: look for an existing Wayback snapshot, else ask
 * Save Page Now (≤ 1 request / 5 s), then write archived_url back into the YAML files (comments preserved).
 * Flags: --dry-run  --limit=<n> (default 60 per run)  --no-save (lookup only)
 */
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { DATA, listFiles, writeAtomic } from './lib/io.ts';
import { parseArgs } from './lib/args.ts';
import { waybackLookup, waybackSave } from './lib/archive.ts';
import { logRun, info } from './lib/log.ts';

const args = parseArgs();
const limit = Number(args.values.get('limit') ?? 60);
const maxSaves = Number(args.values.get('max-saves') ?? 3);
const files = listFiles(DATA, /\.(ya?ml|json)$/).filter((f) => !f.includes(`${join('data', 'config')}`));
const docs = files.map((f) => ({ f, doc: YAML.parseDocument(readFileSync(f, 'utf8')) }));

// collect source nodes lacking archived_url
const todo = new Map<string, YAML.YAMLMap[]>();
for (const { doc } of docs) {
  YAML.visit(doc, {
    Map(_, node) {
      const url = node.get('url'), pub = node.get('publisher'), acc = node.get('accessed');
      if (typeof url === 'string' && pub && acc && !node.get('archived_url')) (todo.get(url) ?? todo.set(url, []).get(url)!).push(node);
    },
  });
}
let errors = 0;
let archived = 0, failed = 0, tried = 0, savesTried = 0;
const found = new Map<string, string>();
for (const url of [...todo.keys()].slice(0, limit)) {
  tried++;
  try {
    let snap = await waybackLookup(url);
    // A capture earlier than the latest date cited for that URL cannot support the record.
    const dates = todo.get(url)!.map(node => String(node.get('published') ?? '').slice(0, 10).replace(/-/g, ''));
    if (snap && dates.some(date => date && snap!.split('/web/')[1].slice(0, 8) < date)) snap = null;
    if (!snap && !args.flags.has('no-save') && !args.dryRun && savesTried < maxSaves) {
      savesTried++;
      snap = await waybackSave(url);
    }
    if (snap) { found.set(url, snap); archived++; } else failed++;
  } catch (e) { errors++; failed++; info(`archive failed ${url}: ${(e as Error).message}`); }
}
if (!args.dryRun) {
  for (const { f, doc } of docs) {
    let changed = false;
    YAML.visit(doc, {
      Map(_, node) {
        const url = node.get('url');
        if (typeof url === 'string' && node.get('accessed') && found.has(url) && !node.get('archived_url')) {
          // insert right after `kind` for readability
          node.set('archived_url', found.get(url));
          changed = true;
        }
      },
    });
    if (changed) writeAtomic(f, f.endsWith('.json') ? JSON.stringify(doc.toJS(), null, 2) + '\n' : doc.toString({ lineWidth: 0 }));
  }
}
logRun('archive-sources', { dry_run: args.dryRun, missing: todo.size, tried, archived, failed });

if (errors && tried === errors) process.exitCode = 1;

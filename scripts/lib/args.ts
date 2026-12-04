export interface Args { dryRun: boolean; flags: Set<string>; values: Map<string, string> }
export function parseArgs(argv = process.argv.slice(2)): Args {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  for (const a of argv) {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    if (!m) continue;
    if (m[2] !== undefined) values.set(m[1], m[2]);
    else flags.add(m[1]);
  }
  return { dryRun: flags.has('dry-run') || process.env.DRY_RUN === '1', flags, values };
}

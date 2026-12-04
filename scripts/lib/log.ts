/** One structured JSON log line per run (and optional detail lines on stderr). */
export function logRun(script: string, fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ script, at: new Date().toISOString(), ...fields }));
}
export function info(msg: string): void {
  if (!process.env.QUIET) console.error(`· ${msg}`);
}

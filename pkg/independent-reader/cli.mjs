import { readFileSync } from 'node:fs';
import { canon } from './canon.mjs';
import { evaluate, evaluateSchemas } from './read.mjs';

export async function parseFile(file) {
  const text = readFileSync(file, 'utf8');
  if (!/\.ya?ml$/.test(file)) return JSON.parse(text);
  return (await import('yaml')).parse(text);
}
export const isSchemaCase = (j) => !j.op && !(j.scenarios ?? []).some((s) => s.op) && Boolean(j.schema || j.old || j.loop || j.records || j.evidence || j.subject || j.step_assignment || (j.scenarios ?? []).some((s) => s.schema));
export const run = (j, context) => (isSchemaCase(j) ? evaluateSchemas(j, context) : evaluate(j));

if (process.argv[1]?.endsWith('cli.mjs')) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node cli.mjs <input.json|input.yaml>'); process.exit(2); }
  console.log(canon(await run(await parseFile(file), { sourcePath: file.replace(/\\/g, '/') })));
}

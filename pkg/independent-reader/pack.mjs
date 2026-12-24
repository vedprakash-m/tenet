// The default `minimal` pack (tech spec §6.1: `pack` defaults to `minimal`), read from the kit.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export function minimalPack() {
  const pack = parse(readFileSync(new URL('../../kit/packs/minimal/pack.yaml', import.meta.url), 'utf8'));
  const ids = pack.stations.map((s) => s.id);
  const edges = [...ids.slice(1).map((to, i) => [ids[i], to]), ...pack.loop_backs.map((l) => [l.from, l.to])];
  return { work_types: pack.work_types, legal_edges: edges };
}

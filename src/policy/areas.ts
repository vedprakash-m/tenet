import { codeownerEntries, codeownerPattern, contextForPolicy } from "./load.js";
import { match } from "./selectors.js";
import type { Policy } from "./types.js";

/** R-144: paths mapped to owners, decision rights and a work-in-progress limit. */
export type Area = {
  name: string;
  source: "tenet.yaml" | "codeowners";
  paths: string[];
  owners: string[];
  decision_rights: string[];
  wip: number | null;
};

export type AreaPaths = { areas: { area: Area; paths: string[] }[]; unmatched: string[] };

type Rule = { area: Area; patterns: string[] };

/** Matching rules in precedence order (the last match wins), and the areas in listing order. */
function read(policy: Policy): { areas: Area[]; rules: Rule[] } {
  const declared = Object.entries(policy.areas ?? {}).filter(([name]) => !name.startsWith("x-"));
  if (declared.length) {
    const rules = declared.map(([name, value]): Rule => ({
      area: {
        name, source: "tenet.yaml", paths: [...(value.paths ?? [])], owners: [...(value.owners ?? [])],
        decision_rights: [...(value.decision_rights ?? [])], wip: value.wip ?? null,
      },
      patterns: value.paths ?? [],
    }));
    return { areas: rules.map((rule) => rule.area), rules };
  }
  const byName = new Map<string, Area>();
  const rules = codeownerEntries(contextForPolicy(policy).codeowners).map(({ pattern, owners }): Rule => {
    const area: Area = byName.get(pattern) ?? {
      name: pattern, source: "codeowners", paths: [pattern], owners: [], decision_rights: [], wip: null,
    };
    // A repeated pattern is one area, owned as its last line says.
    area.owners = [...owners];
    byName.set(pattern, area);
    return { area, patterns: [codeownerPattern(pattern)] };
  });
  return { areas: [...byName.values()], rules };
}

function portable(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/^\/+/, "");
}

function find(rules: readonly Rule[], path: string): Area | null {
  const file = portable(path);
  for (let index = rules.length - 1; index >= 0; index -= 1) {
    const rule = rules[index];
    if (rule?.patterns.length && match(rule.patterns, file)) return rule.area;
  }
  return null;
}

/** Declared areas in file order; else one per CODEOWNERS pattern; else none. */
export function listAreas(policy: Policy): Area[] {
  return read(policy).areas;
}

export function areaOfPath(policy: Policy, path: string): Area | null {
  return find(read(policy).rules, path);
}

export function areasOfPaths(policy: Policy, paths: readonly string[]): AreaPaths {
  const { areas, rules } = read(policy);
  const matched = new Map<string, string[]>();
  const unmatched: string[] = [];
  for (const path of paths) {
    const area = find(rules, path);
    if (area) matched.set(area.name, [...(matched.get(area.name) ?? []), path]);
    else unmatched.push(path);
  }
  return {
    areas: areas.flatMap((area) => {
      const found = matched.get(area.name);
      return found ? [{ area, paths: found }] : [];
    }),
    unmatched,
  };
}

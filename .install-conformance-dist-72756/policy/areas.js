import { codeownerEntries, codeownerPattern, contextForPolicy } from "./load.js";
import { match } from "./selectors.js";
/** Matching rules in precedence order (the last match wins), and the areas in listing order. */
function read(policy) {
    const declared = Object.entries(policy.areas ?? {}).filter(([name]) => !name.startsWith("x-"));
    if (declared.length) {
        const rules = declared.map(([name, value]) => ({
            area: {
                name, source: "tenet.yaml", paths: [...(value.paths ?? [])], owners: [...(value.owners ?? [])],
                decision_rights: [...(value.decision_rights ?? [])], wip: value.wip ?? null,
            },
            patterns: value.paths ?? [],
        }));
        return { areas: rules.map((rule) => rule.area), rules };
    }
    const byName = new Map();
    const rules = codeownerEntries(contextForPolicy(policy).codeowners).map(({ pattern, owners }) => {
        const area = byName.get(pattern) ?? {
            name: pattern, source: "codeowners", paths: [pattern], owners: [], decision_rights: [], wip: null,
        };
        // A repeated pattern is one area, owned as its last line says.
        area.owners = [...owners];
        byName.set(pattern, area);
        return { area, patterns: [codeownerPattern(pattern)] };
    });
    return { areas: [...byName.values()], rules };
}
function portable(path) {
    return path.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/^\/+/, "");
}
function find(rules, path) {
    const file = portable(path);
    for (let index = rules.length - 1; index >= 0; index -= 1) {
        const rule = rules[index];
        if (rule?.patterns.length && match(rule.patterns, file))
            return rule.area;
    }
    return null;
}
/** Declared areas in file order; else one per CODEOWNERS pattern; else none. */
export function listAreas(policy) {
    return read(policy).areas;
}
export function areaOfPath(policy, path) {
    return find(read(policy).rules, path);
}
export function areasOfPaths(policy, paths) {
    const { areas, rules } = read(policy);
    const matched = new Map();
    const unmatched = [];
    for (const path of paths) {
        const area = find(rules, path);
        if (area)
            matched.set(area.name, [...(matched.get(area.name) ?? []), path]);
        else
            unmatched.push(path);
    }
    return {
        areas: areas.flatMap((area) => {
            const found = matched.get(area.name);
            return found ? [{ area, paths: found }] : [];
        }),
        unmatched,
    };
}

import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import { message } from "../core/messages.js";
import { validate } from "../core/schema.js";
import type { Finding, Loop } from "../types/generated.js";

type Step = Loop["steps"][number];
type Target = Extract<Step, { kind: "route" }>["on"]["advance"];

// Depends on unapproved #151 D8. Verify may consume the published Build card.
function localAdvisoryProducer(step: Step): boolean {
  return step.kind === "script" && /^(?:tenet\s+)?verify\s+--local\s+--work\s+\{work\}$/.test(step.run.trim());
}

function graphPointers(loop: Loop, upstreamBuildCard = false): Set<string> {
  const problems = new Set<string>();
  const seen = new Map<string, Step>();
  const ids = new Set(loop.steps.map(({ id }) => id));
  const limits = { rounds: loop.limits.rounds ?? 5, steps: loop.limits.steps ?? 20 };

  function checkTarget(value: Target, at: string): void {
    if (typeof value !== "string") {
      checkTarget(value.goto, at + "/goto");
      checkTarget(value.else, at + "/else");
      return;
    }
    if (value.startsWith("fix:")) {
      const step = seen.get(value.slice(4));
      if (step?.kind !== "agent" || !step.outputs.some((output) => ["definition", "tests", "result"].includes(output))) {
        problems.add(at);
      }
    } else if (value !== "done" && value !== "stop" && !ids.has(value)) {
      problems.add(at);
    }
  }

  for (const [index, step] of loop.steps.entries()) {
    const at = "/steps/" + index;
    if (seen.has(step.id)) problems.add(at + "/id");
    if (step.kind === "route") {
      for (const result of ["advance", "refuse", "human-gate"] as const) {
        checkTarget(step.on[result], at + "/on/" + result);
      }
    } else if (step.kind === "set") {
      for (const [counter, update] of Object.entries(step.set)) {
        if (counter.startsWith("x-")) continue;
        const delta = typeof update === "string" && /^\+?\d+$/.test(update) ? Number(update) : update;
        const cap = counter === "rounds" || counter === "steps" ? limits[counter] : Number.MAX_SAFE_INTEGER;
        if (typeof delta !== "number" || !Number.isSafeInteger(delta) || delta <= 0 || delta > cap) {
          problems.add(at + "/set/" + counter.replaceAll("~", "~0").replaceAll("/", "~1"));
        }
      }
      checkTarget(step.then, at + "/then");
    } else if (step.kind === "human_gate") {
      if (step.options[0]?.option !== "stop") problems.add(at + "/options/0");
      for (const [option, { goto }] of step.options.entries()) {
        checkTarget(goto, at + "/options/" + option + "/goto");
      }
    }

    if (step.kind === "agent" && step.outputs.includes("findings")) {
      const previous = loop.steps.slice(0, index);
      if (step.inputs.includes("definition") && previous.some((earlier) =>
        earlier.kind === "agent" && earlier.outputs.includes("tests"))) {
        problems.add(at + "/inputs");
      }
      const localCard = previous.some((earlier) => localAdvisoryProducer(earlier) ||
        earlier.kind === "script" && /^(?:tenet\s+)?verify(?:\s|$)/.test(earlier.run) && earlier.run.split(/\s+/).includes("--run-checks"));
      if (step.inputs.includes("card") && !localCard && !(loop.applies.station === "verify" && upstreamBuildCard)) {
        problems.add(at + "/inputs");
      }
    }

    seen.set(step.id, step);
  }

  return problems;
}

async function providesBuildCard(dir: string, files: string[]): Promise<boolean> {
  const name = files.find((file) => /^build\.ya?ml$/.test(file));
  if (!name) return false;
  const document = parseDocument(await readFile(path.join(dir, name), "utf8"), { uniqueKeys: true });
  if (document.errors.length) return false;
  let raw: unknown;
  try { raw = document.toJS({ maxAliasCount: 100 }); }
  catch { return false; }
  if (!validate("loop", raw).ok) return false;
  const build = raw as Loop;
  return build.kind === "station" && build.applies.station === "build" &&
    graphPointers(build).size === 0 && build.steps.some(localAdvisoryProducer);
}

async function cardAllowsWrites(cwd: string, card: string, cache: Map<string, boolean>): Promise<boolean> {
  const cached = cache.get(card);
  if (cached !== undefined) return cached;
  if (!/^[a-zA-Z0-9_-]+$/.test(card)) return false;

  let text: string;
  try {
    text = await readFile(path.join(cwd, "kit", "agents", card + ".md"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const frontMatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  if (!frontMatter) return false;
  const doc = parseDocument(frontMatter);
  if (doc.errors.length) return false;
  const cardRecord: unknown = doc.toJS({ maxAliasCount: 100 });
  if (!cardRecord || typeof cardRecord !== "object") return false;
  const { tools, side_effects } = cardRecord as { tools?: unknown; side_effects?: unknown };
  const effects = side_effects && typeof side_effects === "object"
    ? side_effects as Record<string, unknown> : undefined;
  const writes = effects?.filesystem === "write" || effects?.git === "write"
    || (Array.isArray(tools) && tools.some((tool: unknown) => typeof tool === "string"
      && /^(?:write|edit|patch|apply_patch|shell|terminal|exec|git)(?:[-_: ]|$)/i.test(tool)));
  cache.set(card, writes);
  return writes;
}

export async function packLoopFindings(cwd: string): Promise<Finding[]> {
  const dir = path.join(cwd, "kit", "loops");
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
      .map((entry) => entry.name).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const findings: Finding[] = [];
  const cards = new Map<string, boolean>();
  const upstreamBuildCard = await providesBuildCard(dir, names);
  for (const name of names) {
    const file = "kit/loops/" + name;
    const document = parseDocument(await readFile(path.join(dir, name), "utf8"), { uniqueKeys: true });
    let value: unknown;
    let invalidYaml = document.errors.length > 0;
    if (!invalidYaml) {
      try {
        value = document.toJS({ maxAliasCount: 100 });
      } catch {
        invalidYaml = true;
      }
    }
    const result = validate("loop", value, { propertyPointers: true });
    const pointers = new Set(invalidYaml ? [""] : result.errors.map((error) => error.pointer));
    if (result.ok) {
      const loop = value as Loop;
      for (const pointer of graphPointers(loop, upstreamBuildCard)) pointers.add(pointer);
      for (const [index, step] of loop.steps.entries()) {
        if (step.kind === "agent" && step.tools === "read-only" && await cardAllowsWrites(cwd, step.card, cards)) {
          pointers.add("/steps/" + index + "/tools");
        }
      }
    }
    for (const pointer of [...pointers].sort()) {
      findings.push({
        code: "TN-SCHEMA", severity: "error", rule: null, file, line: null,
        ...message("TN-SCHEMA", { path: file, schema: "loop", pointer }),
      });
    }
  }
  return findings;
}

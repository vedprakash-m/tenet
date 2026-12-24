import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { confine } from "../core/fs.js";
import { sha256 } from "../core/hash.js";
import { message } from "../core/messages.js";
import { fail, type Finding } from "../core/output.js";
import { validate } from "../core/schema.js";
import { loadKit, loadPolicy, match } from "../policy/index.js";
import type { AgentCard, Criteria } from "../types/generated.js";

type ReferenceCard = AgentCard & { "x-skills"?: unknown; "x-distinct-from"?: unknown; "x-activation"?: unknown };
type CardCheck = { name: string; role: string; digest: string; activation: "advisory"; valid: boolean };
type CardSource = { filename: string; card: ReferenceCard; digest: string };

const identifier = /^[a-z][a-z0-9-]*$/;
const readTools = new Set(["read", "search"]);
const creatorTools = new Set([...readTools, "edit_assigned_outputs", "tenet_cli"]);
const expectedKind: Record<string, AgentCard["kind"]> = {
  drafter: "creator", "spec-reviewer": "critic", shaper: "creator", "test-writer": "creator",
  builder: "creator", judge: "critic", verifier: "critic",
};
const expectedWrites: Record<string, string[]> = {
  shaper: ["${assignment.definition}", "${assignment.spec_paths}"],
  "test-writer": ["${assignment.test_paths}"],
  builder: ["${assignment.allowed_paths}"],
};

function diagnostic(file: string, detail: string, pointer = "/"): Finding {
  return { ...fail("TN-SCHEMA", message("TN-SCHEMA", { path: file, schema: "agent-card", pointer }).message,
    "Correct the card or the referenced kit artifact, then re-run tenet agent check."), file, detail };
}

export function parseAgentCard(filename: string, text: string): CardSource {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (!header) throw diagnostic(filename, "Card front matter is missing.");
  const parsed = parseDocument(header, { uniqueKeys: true, merge: false });
  if (parsed.errors.length) throw diagnostic(filename, "Card front matter is invalid.");
  let data: unknown;
  try { data = parsed.toJS({ maxAliasCount: 40 }); }
  catch { throw diagnostic(filename, "Card front matter is invalid."); }
  const validation = validate("agent-card", data, { propertyPointers: true });
  const issue = validation.errors[0];
  if (!validation.ok) throw diagnostic(filename, issue?.message ?? "Card is invalid.", issue?.pointer);
  return { filename, card: data as ReferenceCard, digest: "sha256:" + sha256(text) };
}

function violatesScope(card: ReferenceCard): string | undefined {
  const allowed = card.kind === "critic" ? readTools : creatorTools;
  if (card.tools?.some((tool) => !allowed.has(tool))) return "Card requests a tool outside its role.";
  const paths = card.paths?.write ?? [];
  const writes = card.outputs.writes ?? [];
  if (card.kind === "critic") {
    if (paths.length || writes.length || card.side_effects?.filesystem !== "read-only" ||
      card.side_effects?.git !== "none" || card.side_effects?.network !== "none") return "Critic requires read-only access.";
  } else if (card.side_effects?.filesystem !== "write-assigned-only" || card.side_effects?.network !== "none" ||
      [...paths, ...writes].some((item) => item === "**" || item.startsWith("/") || item.split("/").includes(".."))) {
    return "Creator writes must stay in the assignment.";
  }
  const declared = expectedWrites[card.role];
  if (declared && (paths.length !== declared.length || writes.length !== declared.length ||
      declared.some((entry) => !paths.includes(entry) || !writes.includes(entry)))) return "Assigned write paths differ from the role.";
  if (card.role === "test-writer" && (card["x-distinct-from"] !== "builder" ||
      card.inputs.spec_levels.length || card.inputs.sections.length ||
      card.inputs.artifacts.some((item) => !["approved definition", "public interfaces named in the definition"].includes(item)))) {
    return "Test-writer inputs or independence differ from the role.";
  }
  if (card["x-activation"] !== undefined && card["x-activation"] !== "advisory") return "Activation can confer advisory status only.";
  return undefined;
}

async function readText(root: string, filename: string): Promise<string> {
  return readFile(await confine(filename, root), "utf8");
}

export function instantiateCriteriaTemplate(template: unknown, assignment: Pick<Criteria, "work" | "implements">): Criteria {
  const fields = template as Partial<Record<keyof Criteria, unknown>> | null;
  if (fields?.work !== "${assignment.work}" || !Array.isArray(fields.implements) ||
      fields.implements.length !== 1 || fields.implements[0] !== "${assignment.implements}") {
    throw new Error("invalid criteria template placeholders");
  }
  const record = { ...fields, work: assignment.work, implements: [...assignment.implements] };
  if (!validate("criteria", record).ok) throw new Error("invalid instantiated criteria");
  return record as Criteria;
}

async function references(root: string, source: CardSource): Promise<Finding[]> {
  const { filename, card } = source;
  const findings: Finding[] = [];
  if (card.eval_suite && !/^pkg\/evals\/(?:[a-z][a-z0-9-]*\/)+$/.test(card.eval_suite)) {
    findings.push(diagnostic(filename, "Invalid private activation suite reference.", "/eval_suite"));
  }
  const skills = card["x-skills"] ?? [];
  if (!Array.isArray(skills) || skills.some((skill: unknown) => typeof skill !== "string" || !identifier.test(skill))) {
    findings.push(diagnostic(filename, "Invalid skill name.", "/x-skills"));
  } else {
    for (const skill of skills) {
      try { await readText(root, "skills/" + skill + "/SKILL.md"); }
      catch { findings.push(diagnostic(filename, "Unknown skill " + skill + ".", "/x-skills")); }
    }
  }
  for (const dependency of [card.outputs.result_schema, card.finding_schema]) {
    if (!dependency || ["onboarding-draft", "review"].includes(dependency)) continue;
    try {
      if (!identifier.test(dependency)) throw new Error("invalid schema name");
      await readText(root, "schemas/" + dependency + ".json");
    } catch { findings.push(diagnostic(filename, "Unknown result or finding schema " + dependency + ".", "/outputs")); }
  }
  for (const criterion of card.criteria ?? []) {
    if (card.role === "spec-reviewer" && (typeof criterion === "string" || criterion && typeof criterion === "object" &&
        Object.keys(criterion).length === 1 && Object.values(criterion).every((value) => typeof value === "string"))) continue;
    try {
      const item = criterion as { path?: string; template?: true };
      if (!item?.path || !/^criteria\/[a-z0-9-]+\.json$/.test(item.path)) throw new Error("invalid criteria reference");
      const data: unknown = JSON.parse(await readText(root, item.path));
      if (item.template === true) instantiateCriteriaTemplate(data, { work: "pr-1", implements: ["R-1"] });
      else if (!validate("criteria", data).ok) throw new Error("invalid criteria schema");
    } catch { findings.push(diagnostic(filename, "Missing or invalid criteria reference.", "/criteria")); }
  }
  return findings;
}

export function validateAgentAssignment(input: {
  role: string;
  expectedDigest: string;
  actualDigest: string;
  builderDigest?: string;
  allowedPaths: string[];
  resultPaths: string[];
}): string[] {
  const reasons: string[] = [];
  if (input.expectedDigest !== input.actualDigest) reasons.push("Card digest changed after assignment.");
  if (input.role === "test-writer" && input.actualDigest === input.builderDigest) {
    reasons.push("Test-writer and builder share a card definition.");
  }
  if (input.resultPaths.some((file) => !input.allowedPaths.length || !match(input.allowedPaths, file))) {
    reasons.push("Result is outside the assigned paths.");
  }
  return reasons;
}

export async function checkAgentCards(root: string, selected?: string): Promise<{ cards: CardCheck[]; findings: Finding[] }> {
  const cards: CardCheck[] = [];
  const findings: Finding[] = [];
  const names = (await readdir(await confine("agents", root), { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md")).map(({ name }) => name.slice(0, -3)).sort();
  if (selected !== undefined && !names.includes(selected)) {
    return { cards, findings: [diagnostic("agents", "Unknown agent card " + selected + ".")] };
  }
  for (const name of selected === undefined ? names : [selected]) {
    const relative = "agents/" + name + ".md";
    try {
      const source = parseAgentCard(relative, await readText(root, relative));
      const { card } = source;
      const errors = await references(root, source);
      if (name !== card.name || name !== card.role || expectedKind[card.role] && expectedKind[card.role] !== card.kind) {
        errors.push(diagnostic(relative, "Card name, role, or kind differs from its assignment.", "/role"));
      }
      const widened = violatesScope(card);
      if (widened) errors.push(diagnostic(relative, widened, "/tools"));
      if (card.independence && (card.independence.distinct_from === card.name || !names.includes(card.independence.distinct_from))) {
        errors.push(diagnostic(relative, "The independent role must be a distinct card.", "/independence"));
      }
      cards.push({ name, role: card.role, digest: source.digest, activation: "advisory", valid: errors.length === 0 });
      findings.push(...errors);
    } catch (error) {
      const finding = error as Partial<Finding>;
      findings.push(finding.code === "TN-SCHEMA" ? finding as Finding : diagnostic(relative, "Card could not be read."));
    }
  }
  return { cards, findings };
}

async function kitFor(cwd: string): Promise<string> {
  try { return (await loadKit(await loadPolicy({ cwd }))).path; }
  catch (error) {
    if ((error as { code?: string }).code !== "TN-POLICY-MISSING") throw error;
    return fileURLToPath(new URL("../../kit", import.meta.url));
  }
}

export const agentCommand: CommandSpec = {
  ...commandHelp.agent,
  async run(context) {
    const [action, card] = context.args;
    if (action !== "check" || context.args.length > 2 || card && !identifier.test(card)) {
      const code = "TN-USAGE-AGENT";
      const words = message(code, { command: "agent", detail: "expected check [card]" });
      throw fail(code, words.message, words.fix);
    }
    const checked = await checkAgentCards(await kitFor(context.cwd), card);
    return { result: { cards: checked.cards, valid: checked.findings.length === 0 }, findings: checked.findings };
  },
};

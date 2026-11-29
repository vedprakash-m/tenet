import { lstat, readFile } from "node:fs/promises";
import { confine, writeAtomic } from "../core/fs.js";
import { git } from "../core/git.js";
import { message } from "../core/messages.js";
import { fail } from "../core/output.js";
import { validate } from "../core/schema.js";
import { loadPolicy } from "../policy/index.js";
import { resolveCitations } from "../specs/citations.js";
import { citationParts } from "../specs/anchors.js";
import {
  isOpenSpecItem,
  isEscalationDocument,
  isSpecificationDocument,
  parseDoc,
  specMatter,
  type ParsedDoc,
} from "../specs/parse.js";
import type { Assignment, Inventory } from "../types/generated.js";
import { isDraftOutput, validateSpecMatter, writeSpecMatter } from "../specs/front-matter.js";
import { isGovernedSection, measureStatements, readCitationSource, readingMinutes, statements } from "./bless.js";

type CardOptions = { cwd?: string; pr?: number };
type StructuredCardOptions = CardOptions & { format: "result" };
export type OnboardingCardResult = { card: string; drafted_at_rev: string };

const inventoryPath = ".tenet/onboard/inventory.json";
const assignmentPath = ".tenet/onboard/assignment.json";
const skipLabels: Readonly<Record<string, string>> = {
  env: ".env*", credentials: "credentials", vendored: "vendored files",
  archive: "archive folders", generated: "generated files", excluded: "excluded paths",
  binary: "binary files", oversize: "oversized files",
};

export const onboardingCardText = {
  title: (revision: string) => `### Tenet onboarding · drafted from ${revision} · nothing is in force until you bless it`,
  read: (items: string, skipped: string) => `Available to the drafter: ${items} · Skipped: ${skipped}`,
  cited: (count: number) => `Cited: ${count} distinct file${count === 1 ? "" : "s"}`,
  intro: "  intro",
  checklist: (count: number) =>
    `  checklist (${count} ${count === 1 ? "item" : "items"})`,
  tableNoRequirements: (heading: string) =>
    `  ${heading} · table, no requirements`,
  nothing: "none",
  citations: (count: number) => `✓ ${count} ${count === 1 ? "citation resolves" : "citations resolve"} (file and lines exist)`,
  broken: (count: number, total: number) => `! ${count} of ${total} citations need attention`,
  finding: (file: string, line: number | null, words: string) => `  ! ${file}${line === null ? "" : `:${line}`} · ${words}`,
  conflicts: "Conflicts (settle these first)",
  openItem: (id: string, text: string) => `  ! ${id} ${text}`,
  questions: (count: number) => `Open questions (${count})`,
  updated: "Updated the draft revision in:",
  commitFiles: "Commit these files with the setup changes.",
  commit: (pr?: number) => `→ Commit your changes, then rerun tenet onboard --card${pr === undefined ? "" : ` --pr ${pr}`}.`,
  push: "→ Push this branch to set its upstream, or run tenet bless locally.",
  detached: "→ Switch to a branch before opening a pull request, or run tenet bless locally.",
  open: "→ Open a pull request, or run tenet bless locally.",
  sections: (minutes: number) => `Sections (about ${minutes} minute${minutes === 1 ? "" : "s"})`,
  section: (heading: string, count: number, origins: string, minutes: number) =>
    `  ${heading} · ${count} statement${count === 1 ? "" : "s"}${origins ? ` · ${origins}` : ""} · ${minutes} min`,
  missingDraft: "commit a specification draft before running onboard --card",
  noSections: "  No specification sections were found.",
  checkout: (pr: number) => `→ gh pr checkout ${pr}, then tenet bless in your terminal (or edit the files first)`,
  incompatible: "--card cannot be combined with --inventory-only, --refresh or --layout",
} as const;

function diagnostic(code: string, vars: Record<string, string> = {}) {
  const words = message(code, vars);
  return fail(code, words.message, words.fix);
}

async function onboardFile(cwd: string, filename: string, schema: "inventory" | "assignment"): Promise<unknown> {
  const location = await confine(filename, cwd);
  try {
    const value: unknown = JSON.parse(await readFile(location, "utf8"));
    const checked = validate(schema, value);
    if (checked.ok) return value;
    throw diagnostic("TN-SCHEMA", { path: filename, schema, pointer: checked.errors[0]?.pointer || "/" });
  } catch (error) {
    if (error && typeof error === "object" && "severity" in error) throw error;
    throw diagnostic("TN-SCHEMA", { path: filename, schema, pointer: "/" });
  }
}

function sourceList(
  inventory: Inventory,
  excludedPaths = new Set<string>(),
  read: ((file: string) => string | null) | undefined = undefined,
): string {
  const excluded = new Set(excludedPaths);
  if (read) {
    for (const { path: filename } of inventory.docs) {
      const text = read(filename);
      if (text && isEscalationDocument(parseDoc(filename, text))) excluded.add(filename);
    }
  }
  const adrPaths = new Set(inventory.sources.files.filter(({ kind }) => kind === "adr").map(({ path }) => path));
  const namedDocs = inventory.docs
    .filter(({ path }) => !adrPaths.has(path) && !excluded.has(path))
    .map(({ path }) => path);
  const adrs = adrPaths.size;
  const countFiles = (count: number, label: string) => `${count} ${label} file${count === 1 ? "" : "s"}`;
  const groups = [
    ...namedDocs,
    ...(adrs ? [`${adrs} ADR${adrs === 1 ? "" : "s"}`] : []),
    countFiles(inventory.sources.files.filter(({ kind }) => kind === "source").length, "source"),
    countFiles(inventory.tests.length, "test"),
    countFiles(inventory.sources.files.filter(({ kind }) => kind === "instructions").length, "instruction"),
  ];
  const skipCounts = new Map<string, number>();
  for (const { reason } of inventory.sources.skipped) {
    const label = skipLabels[reason] ?? reason;
    skipCounts.set(label, (skipCounts.get(label) ?? 0) + 1);
  }
  const skipped = [...skipCounts.entries()].map(([reason, count]) =>
    `${reason} ${count}`);
  return onboardingCardText.read(groups.join(", "), skipped.join(", ") || onboardingCardText.nothing);
}

function checklistItems(section: { text: string }): number {
  return section.text.split(/\r?\n/).filter((line) =>
    /^\s*[-*+]\s+\[[ xX]\]/.test(line)).length;
}

function hasTable(section: { text: string }): boolean {
  const lines = section.text.split(/\r?\n/);
  return lines.some((line, index) =>
    /^\s*\|.*\|\s*$/.test(line) &&
    index + 1 < lines.length &&
    /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index + 1] ?? ""));
}

function composeCard(
  inventory: Inventory,
  docs: ParsedDoc[],
  read: (file: string) => string | null,
  updated: string[],
  excludedPaths: Set<string>,
  next: string,
): string {
  const governed = docs.flatMap((doc) => doc.sections.filter(isGovernedSection));
  const lines = [
    onboardingCardText.title(inventory.revision.slice(0, 7)),
    sourceList(inventory, excludedPaths, read),
  ];
  const cites = governed.flatMap(statements).flatMap((item) => item.cites);
  const citedFiles = new Set(cites.flatMap((cite) => {
    const parsed = citationParts(cite);
    return parsed ? [parsed.path] : [];
  }));
  lines.push(onboardingCardText.cited(citedFiles.size));
  const findings = docs.flatMap((doc) => resolveCitations({ ...doc, sections: doc.sections.filter(isGovernedSection) }, read));
  lines.push(onboardingCardText.citations(cites.length - findings.length));
  if (findings.length) lines.push(onboardingCardText.broken(findings.length, cites.length));
  for (const finding of findings) {
    lines.push(onboardingCardText.finding(finding.file ?? "?", finding.line, finding.message));
  }
  const conflicts = docs.flatMap((doc) => doc.sections.flatMap((section) => section.conflicts))
    .filter((item) => isOpenSpecItem(item, "conflicts"));
  if (conflicts.length) {
    lines.push(onboardingCardText.conflicts);
    for (const item of conflicts) lines.push(onboardingCardText.openItem(item.id, item.text));
  }
  const questions = docs.flatMap((doc) => doc.sections.flatMap((section) => section.questions))
    .filter((item) => isOpenSpecItem(item, "questions"));
  if (questions.length) {
    lines.push(onboardingCardText.questions(questions.length));
    for (const item of questions) lines.push(onboardingCardText.openItem(item.id, item.text));
  }
  const displayedSections = docs.flatMap((doc) =>
    doc.sections
      .filter(isGovernedSection)
      .map((section) => ({ doc, section })));
  const reviewed = displayedSections.filter(({ section }) =>
    section.slug !== "_preamble" && section.slug !== "completeness-checklist");
  lines.push(onboardingCardText.sections(reviewed.reduce((minutes, { section }) =>
    minutes + readingMinutes(section.text), 0)));
  if (!displayedSections.length) lines.push(onboardingCardText.noSections);
  let currentFile: string | undefined;
  for (const { doc, section } of displayedSections) {
    if (currentFile !== doc.path) {
      currentFile = doc.path;
      lines.push(doc.path);
    }
    if (section.slug === "_preamble") {
      lines.push(onboardingCardText.intro);
      continue;
    }
    if (section.slug === "completeness-checklist") {
      lines.push(onboardingCardText.checklist(checklistItems(section)));
      continue;
    }
    const measured = measureStatements(section);
    if (hasTable(section) && measured.length === 0) {
      lines.push(onboardingCardText.tableNoRequirements(section.heading || section.slug));
      continue;
    }
    const origins = ["asked", "documented", "observed", "inferred", "unlabelled"].flatMap((origin) => {
      const count = measured.filter((item) => (item.origin ?? "unlabelled") === origin).length;
      return count ? [`${count} ${origin}`] : [];
    });
    lines.push(onboardingCardText.section(section.heading || section.slug, measured.length, origins.join(", "), readingMinutes(section.text)));
  }
  if (updated.length) {
    lines.push(onboardingCardText.updated, ...updated.map((file) => `  ${file}`), onboardingCardText.commitFiles);
  }
  lines.push(next);
  return `${lines.join("\n")}\n`;
}

async function nextStep(cwd: string, changes: boolean, pr?: number): Promise<string> {
  if (changes || (await git(["status", "--porcelain"], { cwd })).trim()) return onboardingCardText.commit(pr);
  if (pr !== undefined) return onboardingCardText.checkout(pr);
  if (await git(["rev-parse", "--verify", "@{upstream}"], { cwd }).catch(() => "")) return onboardingCardText.open;
  const branch = await git(["symbolic-ref", "--quiet", "HEAD"], { cwd }).catch(() => "");
  return branch ? onboardingCardText.push : onboardingCardText.detached;
}

export function onboardingCard(options: StructuredCardOptions, write?: typeof writeAtomic): Promise<OnboardingCardResult>;
export function onboardingCard(options?: CardOptions): Promise<string>;
export async function onboardingCard(
  options: CardOptions & { format?: "result" } = {},
  write = writeAtomic,
): Promise<OnboardingCardResult | string> {
  if (options.pr !== undefined && (!Number.isSafeInteger(options.pr) || options.pr < 1)) {
    throw diagnostic("TN-USAGE-ONBOARD", { command: "onboard", detail: "the pull request number must be a positive integer" });
  }
  const cwd = (await git(["rev-parse", "--show-toplevel"], { cwd: options.cwd ?? process.cwd() })
    .catch(() => { throw diagnostic("TN-ENV-NOT-GIT", { path: options.cwd ?? process.cwd() }); })).trimEnd();
  const head = (await git(["rev-parse", "--verify", "HEAD^{commit}"], { cwd })
    .catch(() => { throw diagnostic("TN-ENV-NO-COMMIT"); })).trim();
  const inventory = await onboardFile(cwd, inventoryPath, "inventory") as Inventory;
  const assignment = await onboardFile(cwd, assignmentPath, "assignment") as Assignment;
  const paths = await Promise.all([...new Set(assignment.output.paths)].map(async (relative) => {
    const filename = await confine(relative, cwd);
    const present = await lstat(filename).then((entry) => entry.isFile(), (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
      throw error;
    });
    return { relative, filename, present };
  }));
  const drafts = paths.filter(({ present }) => present);
  if (!drafts.length) throw diagnostic("TN-USAGE-ONBOARD", { command: "onboard", detail: onboardingCardText.missingDraft });
  const policy = await loadPolicy({ cwd }).catch((error: { finding?: unknown }) => { throw error.finding ?? error; });
  const docs: ParsedDoc[] = [];
  const excludedPaths = new Set<string>();
  let existingStamp: string | undefined;
  const patches: Array<{ relative: string; filename: string; original: string; next: string }> = [];
  for (const { relative, filename } of drafts) {
    if (!isDraftOutput(relative, policy.paths.records)) {
      throw diagnostic("TN-SCHEMA", { path: assignmentPath, schema: "assignment", pointer: "/output/paths" });
    }
    const text = await readFile(filename, "utf8");
    const parsed = parseDoc(relative, text, { prefix: policy.specs.id_prefix });
    if (!isSpecificationDocument(parsed)) {
      excludedPaths.add(relative);
      continue;
    }
    const front = specMatter(parsed);
    const validation = validateSpecMatter(relative, front, true);
    if (validation.finding) throw validation.finding;
    const tenet = (parsed.front as { tenet: { drafted_at_rev?: string } }).tenet;
    docs.push(parsed);
    if (typeof tenet.drafted_at_rev === "string" && tenet.drafted_at_rev) {
      existingStamp ??= tenet.drafted_at_rev;
      continue;
    }
    if (!parsed.sections.some((section) => isGovernedSection(section) && section.state === "draft")) continue;
    const committed = await git(["show", `${head}:${relative}`], { cwd }).catch(() => null);
    if (committed === null || committed.replaceAll("\r\n", "\n") !== text.replaceAll("\r\n", "\n")) {
      throw { ...diagnostic("TN-SUBJ-DIRTY", { command: "onboard --card" }), file: relative };
    }
    const { yaml } = validation;
    yaml.setIn(["tenet", "drafted_at_rev"], head);
    patches.push({ relative, filename, original: text, next: writeSpecMatter(yaml, front.body) });
  }
  const next = await nextStep(cwd, patches.length > 0, options.pr);
  const card = composeCard(
    inventory,
    docs,
    readCitationSource(cwd),
    patches.map(({ relative }) => relative),
    excludedPaths,
    next,
  );
  const saved: typeof patches = [];
  try {
    for (const patch of patches) {
      if (await readFile(patch.filename, "utf8") !== patch.original) {
        throw diagnostic("TN-SUBJ-DIRTY", { command: "onboard --card" });
      }
      await write(patch.filename, patch.next);
      saved.push(patch);
    }
  } catch (error) {
    const failures: unknown[] = [error];
    for (const patch of saved.reverse()) {
      try {
        if (await readFile(patch.filename, "utf8") === patch.next) await writeAtomic(patch.filename, patch.original);
      } catch (rollback) { failures.push(rollback); }
    }
    if (failures.length > 1) throw new AggregateError(failures, "Could not restore draft stamps");
    throw error;
  }
  return options.format === "result" ? { card, drafted_at_rev: patches.length ? head : existingStamp ?? head } : card;
}

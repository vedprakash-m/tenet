import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { confine, writeAtomic } from "../core/fs.js";
import { git } from "../core/git.js";
import { jcs, sha256, ulid } from "../core/hash.js";
import { message } from "../core/messages.js";
import { fail, type Finding } from "../core/output.js";
import { validate } from "../core/schema.js";
import { activeLeases } from "../kernel/leases.js";
import { orderedEvents } from "../kernel/reduce.js";
import { subject } from "../kernel/subjects.js";
import { agentLoopSteps, loadKit, loadPolicy, loopStep, match, type LoopStep } from "../policy/index.js";
import type { AgentCard, Event, Packet, StepAssignment, StepResult } from "../types/generated.js";
import { definitionAnswer, localApprovalCounts, sharedApprovalRef } from "./approvals.js";
import { runBaseline } from "./baseline.js";
import { reviewGate } from "./define-loop.js";
import { appendWorkEvent, actorFor, criteriaBinding, packetEvents, projectWork, readWork, refuseQuickPullRequestMutation, type MutationResult, type WorkContext, type WorkIdentity } from "./records.js";
import { withWorkLock } from "./operations.js";
import { scopedRuleBase, scopedRuleInputs } from "./scoped-rules.js";
import { scanText } from "../reports/scan.js";
import { holdsCheckFixHints } from "../verify/fix-hints-file.js";
import { verifyVisualEvidence } from "../verify/visual-evidence.js";
import { isPromiseEvidence, isPromiseObservation, keepPromiseObservation, promiseObservation, validPromiseEvidence } from "../verify/promise-records.js";

type JsonObject = Record<string, unknown>;
type AssignmentOperation = { assignment: StepAssignment; digest: string; path: string };
type Shared = { result: MutationResult & { accepted?: boolean; pin?: { id: string; digest: string } }; findings: Finding[] };

type Receipt = {
  assignment_digest: string;
  fence: string | null;
  actor: string;
  card: { name: string; digest: string };
  inputs: Array<{ name: string; hash: string }>;
  checked_at: string;
};

function problem(code: string, words: string, fix: string): Finding {
  return fail(code, words, fix);
}

function duplicate(code: string, event: string): Finding {
  return {
    ...problem(code, `Already recorded as ${event}; nothing new was written.`, "None needed."),
    severity: "warning",
  };
}

function portable(cwd: string, filename: string): string {
  return path.relative(cwd, filename).replaceAll("\\", "/");
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeJsonNewlines(text: string): string {
  return text.replaceAll("\r\n", "\n");
}

function validateAssignmentCard(text: string, step: LoopStep): AgentCard {
  const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (!frontMatter) {
    throw problem("TN-WORK-AUTHORITY", `Agent card ${step.card ?? "unknown"} has no definition.`, "Restore a valid card.");
  }
  let value: unknown;
  try {
    value = parse(frontMatter);
  } catch {
    throw problem("TN-SCHEMA", `Agent card ${step.card ?? "unknown"} is invalid.`, "Repair the card front matter.");
  }
  if (!validate("agent-card", value).ok) {
    throw problem("TN-SCHEMA", `Agent card ${step.card ?? "unknown"} does not match agent-card.`, "Repair the card.");
  }
  const card = value as AgentCard;
  if (card.name !== step.card || card.role !== step.card) {
    throw problem("TN-WORK-AUTHORITY", `Step ${step.id} requests a different card role.`, "Use the card named by the loop.");
  }
  const tools = card.tools ?? [];
  const allowedTools = card.kind === "critic"
    ? new Set(["read", "search"])
    : new Set(["read", "search", "edit_assigned_outputs", "tenet_cli"]);
  if (tools.some((tool) => !allowedTools.has(tool))) {
    throw problem("TN-WORK-AUTHORITY", `Card ${card.name} requests tools outside its role.`, "Narrow the card tools.");
  }
  const readOnly = step.tools === "read-only";
  if (readOnly && (card.kind !== "critic" || card.side_effects?.filesystem !== "read-only" ||
      card.side_effects?.git !== "none" || card.side_effects?.network !== "none")) {
    throw problem("TN-WORK-AUTHORITY", `Read-only step ${step.id} names a writable card.`, "Use a read-only card.");
  }
  if (!readOnly && (card.side_effects?.filesystem !== "write-assigned-only" ||
      card.side_effects?.network !== "none")) {
    throw problem("TN-WORK-AUTHORITY", `Creator card ${card.name} is not assignment-bound.`, "Narrow its side effects.");
  }
  return card;
}

async function readJson(filename: string): Promise<unknown> {
  return JSON.parse(await readFile(filename, "utf8")) as unknown;
}

async function listJson(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory)).filter((name) => name.endsWith(".json")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function acceptedResultFor(identity: WorkIdentity) {
  const directory = path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "results");
  const candidates = await Promise.all((await listJson(directory)).map(async (name) => {
    const filename = path.join(directory, name);
    const text = await readFile(filename, "utf8");
    const value = JSON.parse(text) as StepResult & { accepted_at?: string; digest?: string };
    const acceptedAt = value.accepted_at;
    const storedDigest = value.digest;
    if (typeof acceptedAt !== "string" || !Number.isFinite(Date.parse(acceptedAt))) {
      throw problem("TN-WORK-STALE", `Accepted result ${name} has no acceptance time.`, "Re-accept the current result.");
    }
    if (typeof storedDigest !== "string") {
      throw problem("TN-WORK-STALE", `Accepted result ${name} has no digest.`, "Re-accept the current result.");
    }
    const canonical = { ...value };
    delete canonical.accepted_at;
    delete canonical.digest;
    if (!validate("step-result", canonical).ok) {
      throw problem("TN-SCHEMA", `Accepted result ${name} has invalid canonical bytes.`, "Re-accept the current result.");
    }
    const digest = "sha256:" + sha256(jcs(canonical));
    if (digest !== storedDigest) {
      throw problem("TN-WORK-STALE", `Accepted result ${name} changed after acceptance.`, "Restore the canonical accepted result.");
    }
    const journalPath = path.join(
      identity.cwd,
      ".tenet",
      "runs",
      identity.packet.id,
      "journal",
      `${sha256(digest)}.json`,
    );
    const journal = await readJson(journalPath).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }) as { result?: unknown; result_path?: unknown; events?: unknown } | undefined;
    const canonicalText = `${JSON.stringify(value, null, 2)}\n`;
    if (!isObject(journal) || !isObject(journal.result) ||
        journal.result.digest !== digest ||
        journal.result_path !== portable(identity.cwd, filename) ||
        !Array.isArray(journal.events) ||
        journal.events.some((event) => !validate("event", event).ok) ||
        jcs(journal.result) !== jcs(value) ||
        text !== canonicalText) {
      throw problem(
        "TN-WORK-STALE",
        `Accepted result ${name} does not match its acceptance journal.`,
        "Resume or restore the canonical accepted result from its journal.",
      );
    }
    return { name, filename, value, digest, acceptedAt: Date.parse(acceptedAt) };
  }));
  const selected = candidates.sort((left, right) =>
    right.acceptedAt - left.acceptedAt || right.name.localeCompare(left.name))[0];
  if (!selected) {
    throw problem(
      "TN-WORK-STALE",
      `Work ${identity.packet.id} has no accepted result.`,
      "Accept a result before running local verification.",
    );
  }
  return {
    id: selected.digest.slice("sha256:".length),
    digest: selected.digest,
    value: selected.value,
    path: portable(identity.cwd, selected.filename),
  };
}

function newestAttempt(files: readonly string[]): { station: string; step: string; attempt: number } | undefined {
  let newest: { station: string; step: string; attempt: number } | undefined;
  for (const name of files) {
    const match = /^([a-z0-9-]+)-([a-z0-9-]+)-(\d+)\.json$/.exec(name);
    if (!match?.[1] || !match[2] || !match[3]) continue;
    const parsed = { station: match[1], step: match[2], attempt: Number(match[3]) };
    if (!newest || parsed.attempt > newest.attempt) newest = parsed;
  }
  return newest;
}

async function newestAssignment(
  identity: WorkIdentity,
  step: string,
): Promise<{ assignment: StepAssignment; digest: string; path: string; receipt: Receipt } | undefined> {
  const directory = path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "assignments");
  const files = (await listJson(directory))
    .filter((name) => name.includes(`-${step}-`) && !name.endsWith(".receipt.json"));
  const candidates = files.flatMap((name) => {
    const match = /^([a-z0-9-]+)-([a-z0-9-]+)-(\d+)\.json$/.exec(name);
    if (!match?.[1] || match[1] !== identity.packet.stage || match[2] !== step || !match[3]) return [];
    return [{ name, attempt: Number(match[3]) }];
  }).sort((left, right) => right.attempt - left.attempt);
  const selected = candidates[0];
  if (!selected) return undefined;
  const filename = path.join(directory, selected.name);
  const assignment = await readJson(filename);
  if (!validate("step-assignment", assignment).ok) throw problem("TN-SCHEMA", `Invalid assignment ${selected.name}.`, "Regenerate the assignment.");
  const receiptName = selected.name.replace(/\.json$/, ".receipt.json");
  const receipt = await readJson(path.join(directory, receiptName));
  if (!isObject(receipt)) throw problem("TN-WORK-STALE", `Assignment ${selected.name} has no receipt.`, "Run tenet assign again.");
  return {
    assignment: assignment as StepAssignment,
    digest: "sha256:" + sha256(jcs(assignment)),
    path: filename,
    receipt: receipt as unknown as Receipt,
  };
}

async function definitionScope(identity: WorkIdentity): Promise<string[]> {
  const filename = path.join(identity.directory, "definition.md");
  try {
    const source = await readFile(filename, "utf8");
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source)?.[1];
    if (front) {
      const data = parse(front) as JsonObject;
      const paths = data.allowed_paths ?? data.paths?.toString();
      if (Array.isArray(paths) && paths.every((item) => typeof item === "string")) return paths as string[];
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return [portable(identity.cwd, identity.directory) + "/**"];
}

async function approvedCriteria(identity: WorkIdentity) {
  const binding = await criteriaBinding(identity);
  const { approval } = await definitionAnswer(identity, await packetEvents(identity));
  if (!approval) {
    throw problem(
      "TN-WORK-STALE",
      "The definition or criteria changed after approval.",
      "Approve the current definition and criteria before assigning the judge.",
    );
  }
  return { ...binding, approval };
}

async function hashInput(identity: WorkIdentity, input: string, lane: string | undefined): Promise<{
  name: string;
  source: string;
  trust: string;
  hash: string;
} | undefined> {
  const optional = input === "context";
  let filename: string | undefined;
  let source = "";
  let trust = "repository";
  if (input === "definition") {
    filename = path.join(identity.directory, "definition.md");
    source = portable(identity.cwd, filename);
  } else if (input === "criteria") {
    await approvedCriteria(identity);
    filename = path.join(identity.directory, "criteria.json");
    source = portable(identity.cwd, filename);
  } else if (input === "card") {
    filename = path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "card.json");
    source = portable(identity.cwd, filename);
    const latest = await acceptedResultFor(identity);
    const card = await readJson(filename).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    if (!isObject(card) ||
        card.work !== identity.packet.id ||
        !isObject(card.result) ||
        card.result.digest !== latest.digest ||
        typeof card.tested_revision !== "string" ||
        card.tested_revision !== await git(["rev-parse", "HEAD^{commit}"], { cwd: identity.cwd }).then((value) => value.trim())) {
      throw problem(
        "TN-WORK-STALE",
        "The proof card does not bind the newest accepted result and current revision.",
        "Run local verification for the current accepted result, then assign the judge again.",
      );
    }
  } else if (input === "tests") {
    const pin = await currentPin(identity);
    if (!pin) {
      if (optional || lane === "quick") return undefined;
      throw problem("TN-WORK-PIN", `No independent test pin is current for ${identity.packet.id}.`, "Run tenet record --pin-tests before assigning build.");
    }
    filename = pin.filename;
    source = `pin:${pin.pin.id}`;
    trust = "pinned";
  } else if (input === "assignment" || input === "intake") {
    filename = path.join(identity.directory, input === "assignment" ? "packet.yaml" : "definition.md");
    source = portable(identity.cwd, filename);
  } else if (input === "result") {
    const selected = await acceptedResultFor(identity);
    filename = path.join(identity.cwd, ...selected.path.split("/"));
    source = selected.path;
  } else if (input === "context") {
    filename = path.join(identity.cwd, ".tenet", "context", `${identity.packet.id}.json`);
    source = portable(identity.cwd, filename);
  } else if (input === "findings") {
    filename = path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "findings.json");
    source = portable(identity.cwd, filename);
  } else {
    filename = path.join(identity.directory, `${input}.json`);
    source = portable(identity.cwd, filename);
  }
  if (!filename) return undefined;
  const bytes = await readFile(filename).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && optional) return undefined;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw problem("TN-WORK-STALE", `Required input ${input} is missing at ${source}.`, "Create the input or rerun the defining step.");
    }
    throw error;
  });
  if (bytes === undefined) return undefined;
  if (input === "findings" && holdsCheckFixHints(bytes)) trust = "untrusted";
  return { name: input, source, trust, hash: "sha256:" + sha256(bytes) };
}

async function leaseFence(identity: WorkIdentity, actor: string, events: Event[], now: Date): Promise<string | null> {
  const released = new Set(events
    .filter((event) => event.type === "lease.released")
    .map((event) => event.data?.lease_event));
  const take = events
    .filter((event) => event.type === "lease.taken" && !released.has(event.id))
    .sort((left, right) => (Date.parse(left.time ?? "") - Date.parse(right.time ?? "")) ||
      left.id.localeCompare(right.id))
    .at(-1);
  if (!take) return null;
  const expires = Date.parse(String(take.data?.expires_at ?? ""));
  if (!Number.isFinite(expires) || expires <= now.getTime()) {
    throw problem(
      "TN-WORK-STALE",
      `Lease ${take.id} has expired.`,
      "Take a new lease before assigning this work.",
    );
  }
  const owner = take.data?.owner ?? take.by;
  if (owner !== actor) {
    throw problem(
      "TN-WORK-ATTEMPT",
      `${String(owner ?? "another actor")} owns the current lease.`,
      "Wait for the lease or ask its owner to release it.",
    );
  }
  return typeof take.data?.fence === "string" ? take.data.fence : take.id;
}

export async function workAssign(
  selector: string | undefined,
  input: { step: string; attempt?: number },
  options: WorkContext = {},
): Promise<{ result: AssignmentOperation; findings: Finding[] }> {
  const { identity } = await readWork(selector, options);
  refuseQuickPullRequestMutation(identity, "assign");
  const policy = await loadPolicy({ cwd: identity.cwd });
  let step: LoopStep;
  try {
    step = await loopStep(policy, identity.packet.stage, input.step);
  } catch (error) {
    if (identity.packet.stage === "intake" && (identity.packet.lane === "careful" || identity.packet.lane === "deep") &&
        error && typeof error === "object" && "code" in error && error.code === "TN-USAGE-WORK") {
      const choices = await agentLoopSteps(policy, "define", identity.packet.lane);
      if (choices.length) {
        throw problem("TN-USAGE-WORK", `Station intake has no loop to assign.`,
            `Run tenet move --to define, then tenet assign --step shape (shape, review, tests).`);
      }
    }
    throw error;
  }
  return withWorkLock(identity, async () => {
    const events = await packetEvents(identity);
    if (step.kind !== "agent" || !step.card) {
      throw problem("TN-USAGE-WORK", `${input.step} is not an agent step.`, "Choose an agent step.");
    }
    if (step.lanes && !step.lanes.includes(identity.packet.lane ?? "")) {
      throw problem("TN-USAGE-WORK", `Step ${step.id} does not apply to lane ${identity.packet.lane ?? "unknown"}.`, "Choose a step for this lane.");
    }
    const actor = options.actor ?? await actorFor(identity.cwd);
    const now = options.now?.() ?? new Date();
    const inputs: StepAssignment["inputs"] = [];
    const stepInputs = step["x-lane-inputs"]?.[identity.packet.lane ?? ""] ?? step.inputs ?? [];
    for (const name of stepInputs) {
      const resolved = await hashInput(identity, name, identity.packet.lane ?? undefined);
      if (resolved) inputs.push(resolved);
    }
    const kit = await loadKit(policy);
    const cardPath = path.join(kit.path, "agents", `${step.card}.md`);
    const cardText = await readFile(cardPath, "utf8").catch(() => {
      throw problem("TN-WORK-STALE", `Agent card ${step.card} is missing.`, "Restore the kit card.");
    });
    validateAssignmentCard(cardText, step);
    if (step.card === "builder" && identity.packet.lane !== "quick") {
      const pin = await currentPin(identity);
      if (pin && pin.pin.baseline.result === "inconclusive") {
        throw problem("TN-WORK-PIN", `Pin ${pin.pin.id} has an inconclusive baseline.`, "Record a distinguishing baseline failure.");
      }
      const builderDigest = "sha256:" + sha256(cardText);
      if (pin && pin.pin.writer.card_digest === builderDigest) {
        throw problem("TN-WORK-PIN", "The test writer and builder use the same card definition.", "Use distinct writer and builder cards.");
      }
    }
    const allowedPaths = [...new Set([...(await definitionScope(identity)), portable(identity.cwd, identity.directory) + "/**"])];
    const recorded = await scopedRuleBase(identity.cwd, identity.packet);
    const scoped = recorded.base ? await scopedRuleInputs(identity.cwd, recorded.base, allowedPaths).catch((error: unknown) => {
      const detail = (error instanceof Error ? error.message : String(error)).split(/\r?\n/)[0]?.slice(0, 240) ?? "unknown Git failure";
      return { inputs: [], omitted: [], warning: `Scoped rules omitted: Git could not read the base tree or rule blobs (${recorded.base}): ${detail}` };
    }) : { inputs: [], omitted: [], warning: undefined };
    inputs.push(...scoped.inputs);
    const warning = recorded.warning ?? scoped.warning;
    const scopedFindings = warning ? [{
      ...problem("TN-WORK-STALE", warning, "Restore the base commit or scoped rule objects before assigning if scoped rules are needed."),
      severity: "warning" as const,
    }] : [];
    scopedFindings.push(...scoped.omitted.map(({ path: filename, reason }) => ({
      ...problem("TN-WORK-STALE", `Scoped rule ${filename} was omitted: ${reason}.`, "Review the rule or reduce the scope before assigning."),
      severity: "warning" as const,
    })));
    const assignmentDirectory = path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "assignments");
    await mkdir(assignmentDirectory, { recursive: true });
    const previous = await newestAssignment(identity, step.id);
    const identical = previous && previous.assignment.card === step.card &&
      jcs(previous.assignment.inputs) === jcs(inputs) &&
      jcs(previous.assignment.allowed_paths) === jcs(allowedPaths);
    if (identical && (input.attempt === undefined || input.attempt === previous.assignment.attempt)) {
      return {
        result: { assignment: previous.assignment, digest: previous.digest, path: portable(identity.cwd, previous.path) },
        findings: [{
          ...problem("TN-WORK-DUPLICATE", `Assignment ${previous.assignment.attempt} is canonical.`, "None needed."),
          severity: "warning",
        }, ...scopedFindings],
      };
    }
    const attempt = previous ? previous.assignment.attempt + 1 : 1;
    if (input.attempt !== undefined && input.attempt !== attempt && input.attempt !== previous?.assignment.attempt) {
      throw problem(
        "TN-WORK-ATTEMPT",
        `Attempt ${input.attempt} is stale; the next attempt is ${attempt}.`,
        "Discard the stale assignment request.",
      );
    }
    const assignment: StepAssignment = {
      work: identity.packet.id,
      station: identity.packet.stage,
      step: step.id,
      attempt: input.attempt ?? attempt,
      card: step.card,
      inputs,
      allowed_paths: allowedPaths,
      budget_tokens: 20_000,
      deadline: new Date(now.getTime() + 60 * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    };
    if (step.card === "judge") {
      assignment["x-judge"] = { required: true,
        instruction: "Return x-judge with judged_commit, judged_tree, verdict (accept or reject), and ordered findings [{code,message,blocking}]." };
    }
    if (!validate("step-assignment", assignment).ok) {
      throw problem("TN-SCHEMA", "The generated assignment is invalid.", "Repair the loop and input records.");
    }
    const bytes = jcs(assignment);
    const digest = "sha256:" + sha256(bytes);
    const base = `${identity.packet.stage}-${step.id}-${assignment.attempt}`;
    const filename = path.join(assignmentDirectory, base + ".json");
    const receipt: Receipt = {
      assignment_digest: digest,
      fence: await leaseFence(identity, actor, events, now),
      actor,
      card: { name: step.card, digest: "sha256:" + sha256(cardText) },
      inputs: inputs.map(({ name, hash }) => ({ name, hash })),
      checked_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    };
    await writeAtomic(filename, JSON.stringify(assignment, null, 2) + "\n");
    await writeAtomic(path.join(assignmentDirectory, base + ".receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
    return {
      result: { assignment, digest, path: portable(identity.cwd, filename) },
      findings: scopedFindings,
    };
  });
}

function parseOutput(reference: string): { path: string; hash: string } | undefined {
  const hash = /^(.*)@(sha256:[a-f0-9]{64})$/.exec(reference);
  if (!hash?.[1] || !hash[2]) return undefined;
  return { path: hash[1], hash: hash[2] };
}

async function resultAssignments(identity: WorkIdentity, result: StepResult): Promise<{
  assignment: StepAssignment;
  digest: string;
  receipt: Receipt;
}> {
  const assignment = await newestAssignment(identity, result.step);
  if (!assignment || assignment.assignment.attempt !== result.attempt) {
    throw problem(
      "TN-WORK-ATTEMPT",
      `Result is for attempt ${result.attempt}; the newest is ${assignment?.assignment.attempt ?? "missing"}.`,
      "Use the newest assignment.",
    );
  }
  if (assignment.digest !== result.assignment_digest) {
    throw problem("TN-WORK-STALE", `Assignment digest changed for ${result.step}.`, "Run tenet assign on the current state.");
  }
  return assignment;
}

async function currentFence(
  identity: WorkIdentity,
  receipt: Receipt,
  asOf: Date,
): Promise<void> {
  const events = await packetEvents(identity);
  const leases = activeLeases(events, asOf.toISOString());
  if (receipt.fence === null) {
    if (leases.some((lease) => lease.by && lease.by !== receipt.actor)) {
      throw problem("TN-WORK-ATTEMPT", "Another owner has taken a lease since assignment.", "Discard this result.");
    }
    return;
  }
  const matches = leases.some((lease) => {
    const event = events.find((entry) => entry.id === lease.event_id);
    return event?.data?.fence === receipt.fence || lease.event_id === receipt.fence;
  });
  if (!matches) {
    throw problem("TN-WORK-STALE", `Assignment fence ${receipt.fence} is no longer current.`, "Take a lease and assign again.");
  }
}

async function finalEvent(
  partial: JsonObject,
  identity: WorkIdentity,
  actor: string,
  previous: string[],
  now: Date,
  acceptedResultDigest: string,
): Promise<Event> {
  const type = partial.type;
  if (typeof type !== "string" || !["claim.stated", "work.changed", "evidence.recorded"].includes(type)) {
    throw problem("TN-WORK-AUTHORITY", `Result may not propose event ${String(type)}.`, "Return only claim.stated, work.changed, or evidence.recorded.");
  }
  const data = isObject(partial.data) ? partial.data : {};
  if (type === "evidence.recorded" && (data.kind === "careful-result" || data.kind === "careful-result-void")) {
    throw problem("TN-WORK-AUTHORITY", `Agents may not propose ${data.kind} evidence.`, "Let result acceptance record this event.");
  }
  if (type === "work.changed") {
    const tasks = parse(await readFile(path.join(identity.directory, "tasks.yaml"), "utf8")) as {
      tasks?: Array<{ id?: unknown }>;
    };
    const known = new Set(tasks.tasks?.map((task) => task.id).filter((id): id is string => typeof id === "string"));
    const done = data.tasks_done;
    if (Object.keys(data).some((key) => key !== "tasks_done") ||
        !Array.isArray(done) || done.length === 0 ||
        new Set(done).size !== done.length ||
        done.some((id) => typeof id !== "string" || !known.has(id))) {
      throw problem(
        "TN-WORK-AUTHORITY",
        "A result may complete only tasks named by tasks.yaml.",
        "Remove unknown tasks and propose only tasks_done.",
      );
    }
  } else if (type === "claim.stated") {
    const claim = data.claim;
    if (Object.keys(data).some((key) => key !== "claim") || !validate("claim", claim).ok) {
      throw problem(
        "TN-WORK-AUTHORITY",
        "A proposed claim.stated event is not a valid claim.",
        "Put one valid claim record under data.claim.",
      );
    }
  } else if (type === "evidence.recorded") {
    if (isPromiseEvidence(data)) {
      if (!validPromiseEvidence(data)) throw problem("TN-SCHEMA", "Promise evidence needs a promise, case, result and recorder proof.", "Name a passing or failing case and its recorded proof.");
      const id = ulid(now);
      const event: Event = { id, prev: previous, type, work: identity.packet.id,
        time: now.toISOString().replace(/\.\d{3}Z$/, "Z"), by: "verifier", data: { ...data, "x-verifier": true, "x-actor": actor } };
      if (!validate("event", event).ok) throw problem("TN-SCHEMA", "A proposed event is invalid.", "Correct the event data.");
      return event;
    }
    if (isPromiseObservation(data)) {
      const id = ulid(now);
      promiseObservation(data, id);
      const event: Event = { id, prev: previous, type, work: identity.packet.id,
        time: now.toISOString().replace(/\.\d{3}Z$/, "Z"), by: "verifier", data: { ...data, "x-verifier": true, "x-actor": actor } };
      if (!validate("event", event).ok) throw problem("TN-SCHEMA", "A proposed event is invalid.", "Correct the event data.");
      return event;
    }
    const pointer = typeof data.evidence === "string" && data.evidence.length > 0;
    const stepResult = data.kind === "step-result" &&
      data.station === identity.packet.stage &&
      data.digest === acceptedResultDigest;
    const primitive = validate("evidence", data).ok;
    if ((!pointer && !stepResult && !primitive) ||
        pointer && Object.keys(data).some((key) => key !== "evidence") ||
        stepResult && Object.keys(data).some((key) => !["kind", "station", "digest"].includes(key))) {
      throw problem(
        "TN-WORK-AUTHORITY",
        "A proposed evidence.recorded event is not a valid evidence pointer or record.",
        "Reference an evidence record or bind a step-result to this station and result digest.",
      );
    }
    if (primitive && data.kind === "attestation" && (data.method === "visual-runtime" || isObject(data.payload) &&
        Array.isArray(data.payload.artifacts) && data.payload.artifacts.some((artifact) => isObject(artifact) &&
          ["screenshot", "recording", "trace"].includes(String(artifact.kind))))) {
      await verifyVisualEvidence(data, identity.cwd);
    }
  }
  const event: Event = {
    id: ulid(now), prev: previous, type, work: identity.packet.id,
    time: now.toISOString().replace(/\.\d{3}Z$/, "Z"), by: actor, data,
  };
  if (!validate("event", event).ok) throw problem("TN-SCHEMA", "A proposed event is invalid.", "Correct the event data.");
  return event;
}

type CarefulOutcome = { event?: Event; finding?: Finding };

async function carefulResultEvent(identity: WorkIdentity, assignment: StepAssignment, receipt: Receipt, result: StepResult,
  digest: string, now: Date, previous: string[]): Promise<CarefulOutcome> {
  if (identity.packet.lane !== "careful" || !["test-writer", "builder", "judge"].includes(assignment.card)) return {};
  const role = assignment.card === "test-writer" ? "test-writer" : assignment.card;
  const events = await packetEvents(identity);
  const ordered = orderedEvents(events, identity.packet.id);
  if (ordered.length !== events.length) throw problem("TN-WORK-STALE", "The careful result history has held events.", "Resolve invalid packet events.");
  const heads = ordered.filter((event) => !ordered.some((other) => other.prev.includes(event.id)));
  if (heads.length > 1) throw problem("TN-WORK-STALE", "Competing careful result heads exist.", "Resolve the packet conflict.");
  const newest = (predicate: (event: Event) => boolean) => [...ordered].reverse().find(predicate);
  const data: JsonObject = {
    kind: "careful-result", role, station: assignment.station, step: assignment.step, attempt: assignment.attempt,
    assignment_digest: result.assignment_digest, card_digest: receipt.card.digest, actor: receipt.actor, result_digest: digest,
  };
  const roleResult = (name: string) => {
    const event = newest((item) => item.type === "evidence.recorded" && item.data?.role === name &&
      (item.data.kind === "careful-result" || item.data.kind === "careful-result-void"));
    return event?.data?.kind === "careful-result" ? event : undefined;
  };
  const unverified = (reason: string, code = "TN-WORK-STALE"): CarefulOutcome => {
    const prior = newest((event) => event.type === "evidence.recorded" &&
      event.data?.kind === "careful-result" && event.data.role === role);
    return {
      ...(prior ? { event: { id: ulid(now), prev: previous, type: "evidence.recorded", work: identity.packet.id,
        time: now.toISOString().replace(/\.\d{3}Z$/, "Z"), by: receipt.actor, data: {
          kind: "careful-result-void", role, station: assignment.station, step: assignment.step, attempt: assignment.attempt,
          assignment_digest: result.assignment_digest, result_digest: digest, replaces: prior.id, reason,
        } } } : {}),
      finding: { ...problem(code, `This change will not count as a verified outcome: ${reason}.`,
        "Continue the work; no careful-result event was written."), severity: "warning" },
    };
  };
  if (role === "test-writer") {
    const cases = new Set<string>();
    for (const reference of result.outputs) {
      const parsed = parseOutput(reference);
      if (!parsed) throw problem("TN-WORK-STALE", `Output ${reference} is not path@sha256:<hex>.`, "Write each output with its content digest.");
      const bytes = await readFile(await confine(parsed.path, identity.cwd), "utf8");
      for (const entry of scanText(parsed.path, bytes).declarations) for (const tag of entry.tags) if (/^AB-\d+$/.test(tag)) cases.add(tag);
    }
    data.cases = [...cases].sort();
    data.outputs = result.outputs.map((item) => {
      const parsed = parseOutput(item);
      if (!parsed) throw problem("TN-WORK-STALE", `Output ${item} is not path@sha256:<hex>.`, "Write each output with its content digest.");
      return { path: parsed.path, digest: parsed.hash };
    });
  } else if (role === "judge") {
    const judge = result["x-judge"] as { judged_commit?: string; judged_tree?: string; verdict?: string; findings?: Array<{ code: string; message: string; blocking: boolean }> } | undefined;
    if (!judge) {
      if (assignment["x-judge"]?.required === true) throw problem("TN-SCHEMA", "The judge result needs x-judge.", "Return judged_commit, judged_tree, verdict and ordered findings in x-judge.");
      return unverified("the judge assignment did not ask for x-judge");
    }
    const revision = typeof judge.judged_commit === "string" ? judge.judged_commit : "";
    const commit = await git(["rev-parse", "--verify", `${revision}^{commit}`], { cwd: identity.cwd })
      .then((value) => value.trim(), () => "");
    const tree = commit ? await git(["rev-parse", "--verify", `${commit}^{tree}`], { cwd: identity.cwd })
      .then((value) => value.trim(), () => "") : "";
    const cardInput = assignment.inputs.find((input) => input.name === "card");
    const cardBytes = cardInput ? await readFile(await confine(cardInput.source, identity.cwd)).catch(() => undefined) : undefined;
    let card: unknown;
    if (cardBytes && "sha256:" + sha256(cardBytes) === cardInput?.hash) {
      try { card = JSON.parse(cardBytes.toString("utf8")) as unknown; }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
    if (!commit || !tree || tree !== judge.judged_tree || !isObject(card) || card.tested_revision !== commit) {
      throw problem("TN-WORK-STALE", "The judged commit or tree does not match the assignment's named revision.", "Judge the named commit and its Git tree.");
    }
    data.judged_commit = judge.judged_commit;
    data.judged_tree = judge.judged_tree;
    data.verdict = judge.verdict;
    data.findings = judge.findings;
    data.findings_digest = "sha256:" + sha256(jcs(judge.findings));
    data.blocking_count = judge.findings?.filter((finding) => finding.blocking).length ?? 0;
  }
  if (role === "judge") {
    const verdict = data.verdict;
    if (verdict === "accept" && Number(data.blocking_count) > 0) {
      throw problem("TN-WORK-AUTHORITY", "An accepting judge cannot have blocking findings.", "Reject the result or clear the blocking findings.");
    }
  }
  if (role === "builder" || role === "judge") {
    const pin = newest((event) => event.type === "evidence.recorded" && event.data?.kind === "pin");
    const writer = roleResult("test-writer");
    if (pin) {
      if (typeof pin.data?.pin !== "string" || !pin.data.pin || typeof pin.data.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(pin.data.digest)) {
        throw problem("TN-WORK-PIN", "The current pin event has invalid pin or digest fields.", "Restore the current pin event.");
      }
      data.pin_event = pin.id; data.pin_id = pin.data.pin; data.pin_digest = pin.data.digest;
    }
    if (writer) data.writer_result_event = writer.id;
    if (role === "builder") data.outputs = result.outputs.map((item) => {
      const parsed = parseOutput(item);
      if (!parsed) throw problem("TN-WORK-STALE", `Output ${item} is not path@sha256:<hex>.`, "Write each output with its content digest.");
      return { path: parsed.path, digest: parsed.hash };
    });
    if (role === "judge") {
      const builder = roleResult("builder");
      if (builder) data.builder_result_event = builder.id;
    }
  }
  const approvalRef = await sharedApprovalRef(identity);
  if (!approvalRef) return unverified("no shared approval reference is recorded");
  const binding = await criteriaBinding(identity);
  data.definition_digest = binding.definition_digest;
  data.criteria_digest = binding.criteria_digest;
  if (role === "builder" || role === "judge") {
    if (!data.pin_event) return unverified("no current pin is recorded", "TN-WORK-PIN");
    if (!data.writer_result_event) return unverified("no accepted writer receipt is recorded");
    if (role === "judge" && !data.builder_result_event) return unverified("no accepted builder receipt is recorded");
  }
  data.approval_ref = approvalRef;
  return { event: { id: ulid(now), prev: previous, type: "evidence.recorded", work: identity.packet.id,
    time: now.toISOString().replace(/\.\d{3}Z$/, "Z"), by: receipt.actor, data } };
}

export async function workResult(
  selector: string | undefined,
  resultFile: string,
  options: WorkContext = {},
): Promise<Shared> {
  const { identity } = await readWork(selector, options);
  refuseQuickPullRequestMutation(identity, "result");
  return withWorkLock(identity, async () => {
    // The command passes an absolute path resolved from where it ran; confine
    // only accepts repository-relative paths.
    const relativeFile = path.isAbsolute(resultFile) ? path.relative(identity.cwd, resultFile) : resultFile;
    const filename = await confine(relativeFile, identity.cwd);
    const parsed = await readJson(filename);
    if (!validate("step-result", parsed).ok || !isObject(parsed)) {
      throw problem("TN-SCHEMA", "The result does not match step-result.", "Correct the result file.");
    }
    const result = parsed as StepResult & { proposed_events: Array<JsonObject> };
    if (result.work !== identity.packet.id) {
      throw problem("TN-WORK-STALE", `Result work is ${result.work}, not ${identity.packet.id}.`, "Use the result for this work.");
    }
    const bound = await resultAssignments(identity, result);
    const now = options.now?.() ?? new Date();
    await currentFence(identity, bound.receipt, now);
    for (const reference of result.outputs) {
      const output = parseOutput(reference);
      if (!output) throw problem("TN-WORK-STALE", `Output ${reference} is not path@sha256:<hex>.`, "Write each output with its content digest.");
      const outputPath = await confine(output.path, identity.cwd);
      if (!match(bound.assignment.allowed_paths, output.path)) {
        throw problem("TN-PATH-ESCAPE", `Output ${output.path} is outside the assigned paths.`, "Write only in allowed_paths.");
      }
      const bytes = await readFile(outputPath).catch(() => {
        throw problem("TN-WORK-STALE", `Output ${output.path} is missing.`, "Restore the output file.");
      });
      if ("sha256:" + sha256(bytes) !== output.hash) {
        throw problem("TN-WORK-STALE", `Output ${output.path} changed after the result.`, "Regenerate the result with current hashes.");
      }
    }
    const resultDigest = "sha256:" + sha256(jcs(result));
    const acceptedResultPath = path.join(
      identity.cwd,
      ".tenet",
      "runs",
      identity.packet.id,
      "results",
      `${bound.assignment.station}-${result.step}-${result.attempt}.json`,
    );
    const prior = await readJson(acceptedResultPath).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    const journalPath = path.join(
      identity.cwd,
      ".tenet",
      "runs",
      identity.packet.id,
      "journal",
      `${sha256(resultDigest)}.json`,
    );
    const journal = await readJson(journalPath).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }) as { result?: unknown; events?: unknown; findings?: unknown } | undefined;
    if (journal !== undefined) {
      if (!isObject(journal.result) || journal.result.digest !== resultDigest ||
          !Array.isArray(journal.events) ||
          journal.events.some((event) => !validate("event", event).ok) ||
          journal.findings !== undefined && (!Array.isArray(journal.findings) || journal.findings.some((finding) =>
            !isObject(finding) || typeof finding.code !== "string" || finding.severity !== "warning" ||
            typeof finding.message !== "string" || typeof finding.fix !== "string"))) {
        throw problem("TN-EV-DUP", "The accepted-result journal has conflicting bytes.", "Restore the canonical journal.");
      }
      for (const event of [...journal.events as Event[]].sort((left, right) => left.id.localeCompare(right.id))) {
        const target = path.join(identity.directory, "events", event.id + ".json");
        const text = JSON.stringify(event, null, 2) + "\n";
        const existingText = await readFile(target, "utf8").catch((error) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw error;
        });
        if (existingText !== undefined && existingText !== text) {
          throw problem("TN-EV-DUP", `Event ${event.id} has conflicting bytes.`, "Keep the canonical event.");
        }
        if (existingText === undefined) {
          await mkdir(path.dirname(target), { recursive: true });
          await writeAtomic(target, text);
        }
      }
      if (!(isObject(prior) && prior.digest === resultDigest)) {
        await writeAtomic(acceptedResultPath, JSON.stringify(journal.result, null, 2) + "\n");
      }
      return {
        result: {
          work: projectWork(identity.packet),
          events: (journal.events as Event[]).map((event) => event.id),
          next: null,
          accepted: true,
        },
        findings: [duplicate("TN-WORK-DUPLICATE", resultDigest), ...(journal.findings as Finding[] | undefined ?? [])],
      };
    }
    const role = bound.assignment.card;
    if (result.proposed_events.some((proposed) => proposed.type === "evidence.recorded" &&
        isObject(proposed.data) && (proposed.data.kind === "careful-result" || proposed.data.kind === "careful-result-void"))) {
      const kind = result.proposed_events.find((proposed) => isObject(proposed.data) &&
        (proposed.data.kind === "careful-result" || proposed.data.kind === "careful-result-void"))?.data?.kind;
      throw problem("TN-WORK-AUTHORITY", `Agents may not propose ${String(kind)} evidence.`, "Let result acceptance record this event.");
    }
    if (result.proposed_events.some((proposed) => proposed.type === "evidence.recorded" &&
        isObject(proposed.data) && (isPromiseObservation(proposed.data) || isPromiseEvidence(proposed.data))) && role !== "verifier") {
      throw problem("TN-WORK-AUTHORITY", "Only a verifier assignment may admit a continuing-promise observation.",
        "Have the verifier record the source and time.");
    }
    if (identity.packet.lane === "careful" && role === "judge" && bound.assignment["x-judge"]?.required === true && !result["x-judge"]) {
      throw problem("TN-SCHEMA", "The judge result needs x-judge.", "Return judged_commit, judged_tree, verdict and ordered findings in x-judge.");
    }
    const allEvents = await packetEvents(identity);
    const heads = allEvents
      .filter((event) => !allEvents.some((other) => other.prev.includes(event.id)))
      .map((event) => event.id);
    const actor = bound.receipt.actor;
    const acceptedEvents: Event[] = [];
    const observations: ReturnType<typeof promiseObservation>[] = [];
    let prev = heads.sort();
    const careful = await carefulResultEvent(identity, bound.assignment, bound.receipt, result, resultDigest, now, prev);
    if (careful.event) { acceptedEvents.push(careful.event); prev = [careful.event.id]; }
    for (const proposed of result.proposed_events) {
      const event = await finalEvent(
        proposed,
        identity,
        actor,
        prev,
        new Date(now.getTime() + acceptedEvents.length),
        resultDigest,
      );
      if (event.type === "evidence.recorded" && event.data && isPromiseObservation(event.data)) {
        observations.push(promiseObservation(event.data, event.id));
      }
      acceptedEvents.push(event);
      prev = [event.id];
    }
    if (options.promiseStore) {
      for (const observation of observations) {
        const kept = await keepPromiseObservation(options.promiseStore, identity.packet.id, observation, "verifier",
          { ...options.promiseContext, filedBy: actor });
        if (!kept.kept) throw problem("TN-WORK-STALE", "The promise observation could not be kept.", "Retry with the records store available.");
      }
    }
    if (bound.assignment.station === "define" && result.step === "review") {
      const gate = await reviewGate(identity, await loadPolicy({ cwd: identity.cwd }), allEvents, acceptedEvents,
        resultDigest, now);
      if (gate) acceptedEvents.push(gate);
    }
    const accepted = { ...result, accepted_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"), digest: resultDigest };
    await writeAtomic(journalPath, JSON.stringify({
      result: accepted,
      result_path: portable(identity.cwd, acceptedResultPath),
      events: acceptedEvents,
      ...(careful.finding ? { findings: [careful.finding] } : {}),
    }, null, 2) + "\n");
    for (const event of [...acceptedEvents].sort((left, right) => left.id.localeCompare(right.id))) {
      const target = path.join(identity.directory, "events", event.id + ".json");
      const text = JSON.stringify(event, null, 2) + "\n";
      try {
        const existingText = await readFile(target, "utf8");
        if (existingText !== text) throw problem("TN-EV-DUP", `Event ${event.id} has conflicting bytes.`, "Keep the canonical event.");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await mkdir(path.dirname(target), { recursive: true });
        await writeAtomic(target, text);
      }
    }
    const resultPath = path.join(
      identity.cwd,
      ".tenet",
      "runs",
      identity.packet.id,
      "results",
      `${bound.assignment.station}-${result.step}-${result.attempt}.json`,
    );
    await writeAtomic(resultPath, JSON.stringify(accepted, null, 2) + "\n");
    return {
      result: { work: projectWork(identity.packet), events: acceptedEvents.map((event) => event.id), next: null, accepted: true },
      findings: careful.finding ? [careful.finding] : [],
    };
  });
}

type PinRecord = {
  id: string;
  work: string;
  assignment_digest: string;
  attempt: number;
  writer: { actor: string; card_digest: string };
  definition_approval: string;
  definition_digest: string;
  baseline: { subject: { kind: string; digest: string }; result: "fail" | "inconclusive"; failure_id?: string };
  cases: string[];
  tests: Array<{ path: string; digest: string }>;
  digest: string;
};

async function currentPin(identity: WorkIdentity): Promise<{ filename: string; pin: PinRecord } | undefined> {
  const directory = path.join(identity.directory, "pins");
  const events = await packetEvents(identity);
  const records = [...events].reverse().filter((event) =>
    event.type === "evidence.recorded" && event.data?.kind === "pin" &&
    typeof event.data?.pin === "string" &&
    typeof event.data?.digest === "string").map((event) => ({
      id: event.data?.pin as string,
      digest: event.data?.digest as string,
    }));
  const seen = new Set<string>();
  for (const record of records) {
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    const filename = path.join(directory, record.id + ".json");
    const text = await readFile(filename, "utf8").catch(() => undefined);
    if (text === undefined) continue;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      continue;
    }
    if (!isObject(value) ||
        value.id !== record.id ||
        value.work !== identity.packet.id ||
        typeof value.assignment_digest !== "string" ||
        typeof value.definition_digest !== "string" ||
        value.id !== sha256(value.assignment_digest + value.definition_digest) ||
        typeof value.digest !== "string" ||
        !Array.isArray(value.tests) ||
        normalizeJsonNewlines(text) !== `${JSON.stringify(value, null, 2)}\n`) continue;
    const withoutDigest = { ...value };
    delete withoutDigest.digest;
    const digest = "sha256:" + sha256(jcs(withoutDigest));
    if (value.digest !== digest || record.digest !== digest) continue;
    const pin = value as unknown as PinRecord;
    const answer = await definitionAnswer(identity, events);
    if (answer.verdict !== null && answer.verdict !== "approve") continue;
    const local = [...events].reverse().find((event) =>
      event.type === "decision.made" && event.data?.name === "approve-definition");
    // An event of this work that says something other than approve is not an approval of the pins.
    const approval = local?.id === pin.definition_approval
      ? local.data?.option === undefined || local.data.option === "approve" ? local : undefined
      : answer.approval?.id === pin.definition_approval ? answer.approval : undefined;
    if (!approval || approval === local && !await localApprovalCounts(identity, events, local)) continue;
    if (approval.data?.definition_digest !== undefined &&
        approval.data?.definition_digest !== pin.definition_digest) continue;
    const definition = await readFile(path.join(identity.directory, "definition.md"));
    if ("sha256:" + sha256(definition) !== pin.definition_digest) continue;
    let changed = false;
    for (const test of pin.tests) {
      const bytes = await readFile(await confine(test.path, identity.cwd)).catch(() => undefined);
      if (!bytes || "sha256:" + sha256(bytes) !== test.digest) {
        changed = true;
        break;
      }
    }
    if (changed) continue;
    return { filename, pin };
  }
  return undefined;
}

/** The baseline of this pin as it was recorded: the file must still be the bytes its event names. */
async function recordedBaseline(identity: WorkIdentity, pinId: string): Promise<PinRecord["baseline"] | undefined> {
  const text = await readFile(path.join(identity.directory, "pins", pinId + ".json"), "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  let pin: PinRecord;
  try { pin = JSON.parse(text) as PinRecord; }
  catch { return undefined; }
  const { digest, ...rest } = pin;
  if (digest !== "sha256:" + sha256(jcs(rest))) return undefined;
  const recorded = (await packetEvents(identity)).some((event) => event.type === "evidence.recorded" &&
    event.data?.kind === "pin" && event.data.pin === pinId && event.data.digest === digest);
  return recorded ? pin.baseline : undefined;
}

export async function recordPinTests(
  selector: string | undefined,
  options: WorkContext = {},
): Promise<{ result: MutationResult & { pin: { id: string; digest: string } }; findings: Finding[] }> {
  const { identity } = await readWork(selector, options);
  refuseQuickPullRequestMutation(identity, "record --pin-tests");
  const assignmentDirectory = path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "assignments");
  const assignmentNames = await listJson(assignmentDirectory);
  const writerNames = assignmentNames.filter((name) => !name.endsWith(".receipt.json")).sort();
  let selected: { assignment: StepAssignment; receipt: Receipt; filename: string; digest: string } | undefined;
  for (const name of [...writerNames].reverse()) {
    const value = await readJson(path.join(assignmentDirectory, name));
    if (!validate("step-assignment", value).ok) continue;
    const assignment = value as StepAssignment;
    if (assignment.card !== "test-writer") continue;
    const receipt = await readJson(path.join(
      assignmentDirectory,
      name.replace(/\.json$/, ".receipt.json"),
    )) as Receipt;
    selected = {
      assignment,
      receipt,
      filename: path.join(assignmentDirectory, name),
      digest: "sha256:" + sha256(jcs(assignment)),
    };
    break;
  }
  if (!selected) throw problem("TN-WORK-PIN", "No accepted test-writer assignment is available.", "Run the define loop's test-writer step.");
  const resultPath = path.join(
    identity.cwd,
    ".tenet",
    "runs",
    identity.packet.id,
    "results",
    `${selected.assignment.station}-${selected.assignment.step}-${selected.assignment.attempt}.json`,
  );
  const writerResult = await readJson(resultPath) as StepResult;
  if (!writerResult || writerResult.assignment_digest !== selected.digest) {
    throw problem("TN-WORK-PIN", "The test-writer result is not accepted for the current assignment.", "Accept the current result first.");
  }
  let binding: Awaited<ReturnType<typeof criteriaBinding>>;
  let approval: Event;
  try {
    const current = await approvedCriteria(identity);
    binding = current;
    approval = current.approval;
  } catch (error) {
    const code = (error as { code?: string }).code;
    throw code === "TN-WORK-STALE" || code === "TN-SCHEMA"
      ? problem("TN-WORK-PIN", (error as Finding).message, (error as Finding).fix)
      : error;
  }
  const definitionDigest = binding.definition_digest;
  // Only a case that a test proves can be mapped to a pinned test.
  const cases = binding.criteria.acceptance.filter((entry) => entry.methods.includes("test")).map((entry) => entry.id).sort();
  const tests: Array<{ path: string; digest: string }> = [];
  for (const output of writerResult.outputs) {
    const parsed = parseOutput(output);
    if (!parsed) continue;
    const bytes = await readFile(await confine(parsed.path, identity.cwd));
    tests.push({ path: parsed.path, digest: "sha256:" + sha256(bytes) });
  }
  tests.sort((left, right) => left.path.localeCompare(right.path));
  let baseline: PinRecord["baseline"] = {
    subject: { kind: "git-tree", digest: "" },
    result: "inconclusive",
  };
  const packet = identity.packet as Packet & { "x-base"?: string; "x-base-commit"?: string };
  const configuredBase = packet["x-base"] ?? packet["x-base-commit"];
  let baseRef: string;
  if (configuredBase) {
    baseRef = await git(["merge-base", "HEAD", configuredBase], { cwd: identity.cwd })
      .then((value) => value.trim(), async () =>
        (await git(["rev-parse", configuredBase], { cwd: identity.cwd })).trim())
      .catch(() => {
        throw problem("TN-WORK-PIN", `Configured base ${configuredBase} is unavailable.`, "Fetch or restore the recorded work base.");
      });
  } else {
    baseRef = await git(["merge-base", "HEAD", "origin/HEAD"], { cwd: identity.cwd })
      .then((value) => value.trim(), async () => (await git(["rev-parse", "HEAD"], { cwd: identity.cwd })).trim());
  }
  const policy = await loadPolicy({ cwd: identity.cwd });
  const pinId = sha256(selected.digest + definitionDigest);
  const treeSubject = await subject(baseRef, { records_dir: policy.paths.records }, { cwd: identity.cwd });
  const unproven: Finding[] = [];
  // A rerun returns the same pin, so the baseline already recorded on this base is not run again.
  const kept = await recordedBaseline(identity, pinId);
  if (kept && kept.subject.digest === treeSubject.digest) baseline = kept;
  else {
    // The writer's evidence is its own words. Only a run of the pinned tests on the base proves they failed there.
    const run = await runBaseline({
      cwd: identity.cwd, commit: baseRef, policy, tests: tests.map((entry) => entry.path), cases,
    });
    baseline = {
      subject: treeSubject,
      ...(run.failed ? { result: "fail", failure_id: run.failure_id } : { result: "inconclusive" }),
    };
    if (!run.failed) {
      unproven.push({ code: "TN-WORK-PIN", severity: "warning", rule: null, file: null, line: null,
        message: `The baseline is inconclusive: ${run.reason}.`,
        fix: "Correct the tests or their dependencies, then record a new test-writer attempt." });
    }
  }
  const withoutDigest: Omit<PinRecord, "digest"> = {
    id: pinId,
    work: identity.packet.id,
    assignment_digest: selected.digest,
    attempt: selected.assignment.attempt,
    writer: { actor: selected.receipt.actor, card_digest: selected.receipt.card.digest },
    definition_approval: approval.id,
    definition_digest: definitionDigest,
    baseline,
    cases: [...cases].sort(),
    tests,
  };
  const pin = { ...withoutDigest, digest: "sha256:" + sha256(jcs(withoutDigest)) };
  const directory = path.join(identity.directory, "pins");
  const filename = path.join(directory, pinId + ".json");
  const canonical = `${JSON.stringify(pin, null, 2)}\n`;
  const existing = await readFile(filename, "utf8").catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (existing !== undefined) {
    if (normalizeJsonNewlines(existing) !== canonical) {
      throw problem(
        "TN-WORK-PIN",
        `Independent pin ${pin.id} has conflicting bytes.`,
        "Restore the pin from its recorded evidence or record it again with the independent writer.",
      );
    }
    const recorded = (await packetEvents(identity)).find((event) =>
      event.type === "evidence.recorded" &&
      event.data?.kind === "pin" &&
      event.data?.pin === pin.id &&
      event.data?.digest === pin.digest);
    if (recorded) {
      return {
        result: {
          work: projectWork(identity.packet), events: [], next: null,
          pin: { id: pin.id, digest: pin.digest },
        },
        findings: [duplicate("TN-WORK-DUPLICATE", pin.id), ...unproven],
      };
    }
    const event = await appendWorkEvent(identity, "evidence.recorded", {
      kind: "pin",
      pin: pin.id,
      digest: pin.digest,
      producer: { source: "local" },
    }, options);
    return {
      result: {
        work: projectWork(identity.packet), events: [event.id], next: null,
        pin: { id: pin.id, digest: pin.digest },
      },
      findings: unproven,
    };
  }

  await writeAtomic(filename, canonical);
  const event = await appendWorkEvent(identity, "evidence.recorded", {
    kind: "pin",
    pin: pin.id,
    digest: pin.digest,
    producer: { source: "local" },
  }, options);
  return {
    result: {
      work: projectWork(identity.packet), events: [event.id], next: null,
      pin: { id: pin.id, digest: pin.digest },
    },
    findings: unproven,
  };
}

export async function latestAcceptedResult(
  selector: string | undefined,
  options: WorkContext = {},
): Promise<{ id: string; digest: string; value: StepResult & { digest?: string }; path: string }> {
  const { identity } = await readWork(selector, options);
  return acceptedResultFor(identity);
}

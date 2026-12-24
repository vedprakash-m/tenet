import { randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, parseDocument, stringify } from "yaml";
import { confine, writeAtomic } from "../core/fs.js";
import { git } from "../core/git.js";
import { jcs, sha256, ulid } from "../core/hash.js";
import { message } from "../core/messages.js";
import { fail, type Finding } from "../core/output.js";
import { safeFactoryText, validate } from "../core/schema.js";
import { activeLeases } from "../kernel/leases.js";
import { replay } from "../kernel/replay.js";
import { subject } from "../kernel/subjects.js";
import { firstLoopStep, loadKit, loadPolicy } from "../policy/index.js";
import type { Event, Loop, Packet } from "../types/generated.js";
import { withDefinitionRequest } from "./approvals.js";
import { defineNext } from "./define-loop.js";
import { factoryPurpose, recordFactoryRun } from "./factory.js";
import { campaignChild } from "./campaign.js";
import { factorySelectors } from "../policy/factory.js";
import { runLink } from "./run-links.js";
import { appendDisposition, findCreations, isIntakeRecord, validRequestId, type IntakeInput, type IntakeResult } from "./intake-dispositions.js";
import { applyPromiseDecision, promotedPromise, verifiedPromiseDecisionEvidence, promoteContinuingPromises, recorderCloseProof } from "../verify/promise-records.js";
import { sameLogin } from "../verify/decisions.js";
import { projectNextActions, projectWorkNext, thresholdGate } from "../views/next.js";
import {
  actorFor,
  appendWorkEvent,
  criteriaBinding,
  packetEvents,
  projectWork,
  readWork,
  refuseQuickPullRequestMutation,
  selectedWork,
  updatePacket,
  type MutationResult,
  type WorkContext,
  type WorkIdentity,
} from "./records.js";

type OperationResult<T> = { result: T; findings: Finding[] };
type SharedOperation = OperationResult<MutationResult>;
type WorkNextInput = WorkContext & { work: string };
type RecordRunInput = WorkContext & { work: string; file: string };

const packetTypes = new Set(["feature", "defect", "risk", "debt", "spec", "experiment", "ops", "agent", "factory"]);
const lanes = new Set(["quick", "careful", "deep"]);

function utcSeconds(now: Date): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function utcMinute(now: Date): string {
  return now.toISOString().slice(0, 16) + "Z";
}

function portable(cwd: string, filename: string): string {
  return path.relative(cwd, filename).replaceAll("\\", "/");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function issue(code: string, words: string, fix: string): Finding {
  return fail(code, words, fix);
}

function duplicate(event: string, result: MutationResult): OperationResult<MutationResult> {
  return {
    result,
    findings: [{
      ...issue("TN-WORK-DUPLICATE", `Already recorded as ${event}; nothing new was written.`, "None needed."),
      severity: "warning",
    }],
  };
}

export function packLoopRoute(
  loop: Loop,
  evaluation: {
    verdict: "advance" | "refuse" | "human gate";
    disposition: "blocks" | "advises" | "records";
  },
  rounds = 0,
): { edge: "advance" | "refuse" | "human-gate"; target: string } {
  const edge = evaluation.verdict === "refuse"
    ? evaluation.disposition === "blocks" ? "refuse" : "advance"
    : evaluation.verdict === "human gate" ? "human-gate" : "advance";
  const route = loop.steps.find((step) => step.kind === "route");
  if (!route || route.kind !== "route") {
    throw issue("TN-SCHEMA", `Loop ${loop.loop} has no route step.`, "Repair the station loop.");
  }
  const target = route.on[edge];
  if (typeof target === "string") return { edge, target };
  const condition = /^rounds\s*<\s*limits\.rounds$/.test(target.if)
    ? rounds < (loop.limits.rounds ?? 5)
    : false;
  return { edge, target: condition ? target.goto : target.else };
}

function shared(identity: WorkIdentity, events: string[] = []): MutationResult {
  return {
    work: projectWork(identity.packet),
    events,
    next: null,
  };
}

async function nextSummary(identity: WorkIdentity, events: Event[]): Promise<MutationResult["next"]> {
  const policy = await loadPolicy({ cwd: identity.cwd });
  const step = await firstLoopStep(policy, identity.packet.stage, identity.packet.lane);
  const action = projectNextActions(projectWork(identity.packet), events, undefined, undefined, step?.id)[0];
  return action ? { who: action.who, action: action.action, command: action.command } : null;
}

async function packetHistory(
  identity: WorkIdentity,
  target: Packet["history"][number]["to"],
  now: Date,
  actor: string,
  reason?: string,
): Promise<Packet> {
  return updatePacket(identity, (document, packet) => {
    document.addIn(["history"], {
      at: utcMinute(now),
      ...(target === "build" || target === "verify" || target === "integrate" || target === "close"
        ? { from: packet.stage } : {}),
      to: target,
      by: actor,
      ...(reason ? { reason } : {}),
    });
  });
}

async function optionalGit(args: string[], cwd: string): Promise<string | null> {
  return git(args, { cwd }).then((value) => value.trim() || null, () => null);
}

async function dirtyTracked(cwd: string): Promise<Array<{ path: string; untracked: boolean }>> {
  const output = await git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd });
  return output.split("\0").filter(Boolean).map((entry) => ({
    path: entry.slice(3).replaceAll("\\", "/"),
    untracked: entry.startsWith("??"),
  }));
}

type CreationIntent = {
  ulid: string;
  alias: string;
  slug: string;
  title: string;
  type: string;
  work_type: string;
  purpose?: string;
  improvement?: string;
  lane: string;
  base: string;
  base_commit: string;
  branch: string;
  request?: string;
};

async function matchingCreationIntent(
  cwd: string,
  input: { title: string; type: string; workType: string; lane: string; purpose?: string; improvement?: string },
): Promise<{ filename: string; value: CreationIntent } | undefined> {
  const directory = path.join(cwd, ".tenet", "runs", "new");
  try {
    const names = (await readdir(directory)).filter((name) => name.endsWith(".json")).sort();
    for (const name of [...names].reverse()) {
      const filename = path.join(directory, name);
      const value = JSON.parse(await readFile(filename, "utf8")) as CreationIntent;
      if (value.title === input.title && value.type === input.type &&
          value.work_type === input.workType && value.lane === input.lane &&
          value.purpose === input.purpose && value.improvement === input.improvement) {
        return { filename, value };
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return undefined;
}

async function branchHasPacket(cwd: string, branch: string, alias: string, records: string): Promise<boolean> {
  const prefix = `${records}/packets/`;
  const listed = await git(["ls-tree", "-r", "--name-only", "-z", `refs/heads/${branch}`, "--", prefix], { cwd });
  for (const filename of listed.split("\0")) {
    if (!filename.startsWith(prefix)) continue;
    const folder = filename.slice(prefix.length).split("/")[0] ?? "";
    if (!new RegExp(`^${alias}(?:-|$)`).test(folder) || filename !== `${prefix}${folder}/packet.yaml`) continue;
    const text = await git(["show", `refs/heads/${branch}:${filename}`], { cwd });
    const document = parseDocument(text, { uniqueKeys: true });
    if (document.errors.length) continue;
    const packet = document.toJS({ maxAliasCount: 100 }) as { id?: unknown; alias?: unknown } | null;
    if ((packet?.id ?? packet?.alias) === alias) return true;
  }
  return false;
}

async function linkedWorktree(cwd: string, branch: string): Promise<string | undefined> {
  const output = await git(["worktree", "list", "--porcelain", "-z"], { cwd });
  let worktree: string | undefined;
  for (const field of output.split("\0")) {
    if (field.startsWith("worktree ")) worktree = field.slice("worktree ".length);
    else if (field === `branch refs/heads/${branch}` && worktree &&
      path.resolve(worktree) !== path.resolve(cwd)) return path.normalize(worktree);
  }
  return undefined;
}

async function strayBranch(cwd: string, branch: string, alias: string, title: string): Promise<Finding> {
  const linked = await linkedWorktree(cwd, branch);
  if (linked) {
    return issue(
      "TN-WORK-EXISTS",
      `Branch ${branch} for "${title}" is already checked out in linked worktree ${linked}; it may hold uncommitted work.`,
      `Use that worktree for ${alias}, or choose another title.`,
    );
  }
  const words = message("TN-WORK-EXISTS", { branch, alias });
  return issue("TN-WORK-EXISTS", words.message, words.fix);
}

async function nextAlias(cwd: string, records: string, slug: string, title: string): Promise<string> {
  const occupied = new Set<string>();
  const branches = new Set<string>();
  const localBranches = new Set<string>();
  const packets = path.join(cwd, ...records.split("/"), "packets");
  try {
    for (const entry of await readdir(packets, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const match = /^(CP-\d{4})(?:-|$)/.exec(entry.name);
        if (match?.[1]) occupied.add(match[1]);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const listed = await optionalGit(["ls-tree", "-r", "--name-only", "refs/tenet/records"], cwd);
  if (listed) {
    for (const filename of listed.split(/\r?\n/)) {
      const match = /^works\/(CP-\d{4})\//.exec(filename);
      if (match?.[1]) occupied.add(match[1]);
    }
  }
  const refs = await optionalGit(["for-each-ref", "--format=%(refname)", "refs/heads/tenet/", "refs/remotes/"], cwd);
  if (refs) {
    for (const ref of refs.split(/\r?\n/)) {
      const match = /^(?:refs\/heads\/tenet\/|refs\/remotes\/[^/]+\/tenet\/)(CP-\d{4})(?:-|$)/.exec(ref);
      if (match?.[1]) branches.add(match[1]);
      if (ref.startsWith("refs/heads/")) localBranches.add(ref.slice("refs/heads/".length));
    }
  }
  for (let index = 1; index <= 9999; index += 1) {
    const alias = `CP-${String(index).padStart(4, "0")}`;
    if (occupied.has(alias)) continue;
    const branch = `tenet/${alias}-${slug}`;
    if (localBranches.has(branch) && !await branchHasPacket(cwd, branch, alias, records)) throw await strayBranch(cwd, branch, alias, title);
    if (!branches.has(alias)) return alias;
  }
  throw issue("TN-WORK-EXISTS", "No CP-xxxx work alias is available.", "Compact or retire completed packets.");
}

function processLive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw error;
  }
}

async function claimStale(pathname: string, ownerFile: string): Promise<boolean> {
  const acquired = await link(ownerFile, pathname).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") return false;
    throw error;
  });
  if (acquired) return true;
  const owner = await readFile(pathname, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (owner === undefined) return false;
  const raw = owner.trim();
  const pid = Number(raw);
  if (raw !== "" && Number.isSafeInteger(pid) && pid > 0 && processLive(pid)) return false;
  const current = await readFile(pathname, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (current === owner) await rm(pathname, { force: true });
  return false;
}

async function withNewLock<T>(cwd: string, work: () => Promise<T>): Promise<T> {
  const common = (await git(["rev-parse", "--git-common-dir"], { cwd })).trim();
  const directory = path.join(path.resolve(cwd, common), "tenet", "runs", "new");
  await mkdir(directory, { recursive: true });
  const filename = path.join(directory, ".lock");
  const ownerFile = path.join(directory, `.lock.owner-${process.pid}-${randomUUID()}`);
  const deadline = Date.now() + 60_000;
  // Publish a complete PID atomically; an empty lock can only be a legacy interrupted creation.
  await writeFile(ownerFile, String(process.pid), { flag: "wx" });
  try {
    while (true) {
      if (Date.now() >= deadline) {
        throw issue("TN-WORK-ATTEMPT", "Another Tenet command holds the new-work lock.",
          `Wait, then retry. If no Tenet command is running, remove ${filename}.`);
      }
      const acquired = await link(ownerFile, filename).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") return false;
        throw error;
      });
      if (acquired) {
        try {
          return await work();
        } finally {
          await rm(filename, { force: true });
        }
      }
      const owner = await readFile(filename, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (owner === undefined) continue;
      const rawOwner = owner.trim();
      const pid = Number(rawOwner);
      const invalidOwner = rawOwner === "" || !Number.isSafeInteger(pid) || pid <= 0;
      if (invalidOwner) {
        if (rawOwner === "") {
          const current = await stat(filename).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
          });
          if (!current) continue;
          // Give an older process that created an empty lock time to publish its owner.
          if (Date.now() - current.mtimeMs < 500) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            continue;
          }
        }
        const claimPath = `${filename}.stale-invalid`;
        if (await claimStale(claimPath, ownerFile)) {
          try {
            const current = await readFile(filename, "utf8").catch((error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return undefined;
              throw error;
            });
            if (current === owner) await rm(filename, { force: true });
          } finally {
            await rm(claimPath, { force: true });
          }
        }
        continue;
      }
      if (Number.isSafeInteger(pid) && pid > 0) {
        if (!processLive(pid)) {
          const claimPath = `${filename}.stale-${pid}`;
          if (await claimStale(claimPath, ownerFile)) {
            try {
              const current = await readFile(filename, "utf8").catch((error: NodeJS.ErrnoException) => {
                if (error.code === "ENOENT") return undefined;
                throw error;
              });
              if (current === owner) await rm(filename, { force: true });
            } finally {
              await rm(claimPath, { force: true });
            }
          }
          continue;
        }
      }
      if (Date.now() >= deadline) {
        throw issue("TN-WORK-ATTEMPT", "Another Tenet command holds the new-work lock.",
          `Wait, then retry. If no Tenet command is running, remove ${filename}.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    await rm(ownerFile, { force: true });
  }
}

async function createdPacketDirt(cwd: string, records: string, item: string): Promise<boolean> {
  const prefix = `${records}/packets/`;
  if (!item.startsWith(prefix)) return false;
  const folder = item.slice(prefix.length).split("/")[0] ?? "";
  const alias = /^(CP-\d{4})-.+$/.exec(folder)?.[1];
  if (!alias || !await optionalGit(["show-ref", "--verify", `refs/heads/tenet/${folder}`], cwd)) return false;
  const directory = path.join(cwd, ...records.split("/"), "packets", folder);
  const packet = await readFile(path.join(directory, "packet.yaml"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  if (!packet) return false;
  const raw = parse(packet) as { id?: unknown; "x-ulid"?: unknown };
  if (raw.id !== alias || typeof raw["x-ulid"] !== "string") return false;
  return readFile(path.join(directory, "events", `${raw["x-ulid"]}.json`), "utf8")
    .then((text) => {
      const event = JSON.parse(text) as { type?: unknown; work?: unknown; id?: unknown };
      return event.type === "work.created" && event.work === alias && event.id === raw["x-ulid"];
    }, (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
}

function slugFor(title: string): string {
  const slug = title.toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{ASCII}]/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  if (!slug) throw issue("TN-USAGE-WORK", "A work title must contain ASCII letters or numbers.", "Choose a plain work title.");
  return slug;
}

type NewWorkInput = {
  title: string;
  type: string;
  workType: string;
  lane?: string;
  base?: string;
  parent?: string;
  campaignTarget?: string;
  purpose?: string;
  improvement?: string;
  request?: string;
  allowedDirty?: string[] | undefined;
  /** The command a refusal tells the user to run again. */
  rerun?: string;
};

export async function workNew(
  input: NewWorkInput,
  options: WorkContext = {},
): Promise<SharedOperation & { result: MutationResult & { branch: string } }> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const lane = input.lane ?? "careful";
  if (!packetTypes.has(input.type) || !input.workType || !lanes.has(lane)) {
    throw issue(
      "TN-USAGE-WORK",
      "new needs a packet type, pack work type, and quick, careful, or deep lane",
      "Pass --type, --work-type, and a supported --lane.",
    );
  }
  factoryPurpose(input);
  if (input.request !== undefined && (!validRequestId(input.request) || lane === "quick")) {
    throw issue(
      "TN-USAGE-WORK",
      "--request takes a request id and needs a lane that creates a work packet",
      "Run tenet intake --source <ref> --show for the id, and use the careful or deep lane.",
    );
  }
  if (lane === "quick") {
    return {
      result: {
        work: null,
        events: [],
        next: { who: "person", action: "open-pull-request", command: null },
        branch: "",
      },
      findings: [],
    };
  }
  return withNewLock(cwd, () => createWork(input, options, cwd, lane));
}

async function linkedIntent(
  filename: string,
  input: NewWorkInput,
  lane: string,
): Promise<{ filename: string; value: CreationIntent } | undefined> {
  const text = await readFile(filename, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (text === undefined) return undefined;
  const value = JSON.parse(text) as CreationIntent;
  if (value.title !== input.title || value.type !== input.type || value.work_type !== input.workType ||
      value.lane !== lane || value.purpose !== input.purpose || value.improvement !== input.improvement) {
    throw issue("TN-WORK-EXISTS", `${value.alias} "${value.title}" is already being created for this request.`,
      `Run tenet new again with that title, type ${value.type}, work type ${value.work_type} and lane ${value.lane}.`);
  }
  return { filename, value };
}

/** The work already made for a request, on its branch. A retry never makes a second one. */
async function requestedWork(
  cwd: string,
  records: string,
  request: string,
): Promise<SharedOperation & { result: MutationResult & { branch: string } } | undefined> {
  const made = await findCreations(cwd, records, request);
  const [only] = made;
  if (!only) return undefined;
  const branch = `tenet/${only.folder}`;
  if (made.length > 1) {
    throw issue("TN-WORK-EXISTS", `More than one work item was created for this request: ${made.map((item) => item.work).join(", ")}.`,
      "Keep one creation before continuing.");
  }
  if (!only.here) {
    if (!await optionalGit(["show-ref", "--verify", `refs/heads/${branch}`], cwd) || await linkedWorktree(cwd, branch)) {
      throw await strayBranch(cwd, branch, only.work, only.folder);
    }
    await git(["switch", branch], { cwd });
  }
  const identity = await selectedWork(cwd, only.work);
  return {
    result: { ...shared(identity), branch },
    findings: [{
      ...issue("TN-WORK-DUPLICATE", `Branch ${branch} already contains ${only.work}.`, "None needed."),
      severity: "warning",
    }],
  };
}

async function createWork(
  input: NewWorkInput,
  options: WorkContext,
  cwd: string,
  lane: string,
): Promise<SharedOperation & { result: MutationResult & { branch: string } }> {
  const policy = await loadPolicy({ cwd });
  const records = policy.paths.records.replaceAll("\\", "/").replace(/\/+$/, "");
  const packetsRoot = path.join(cwd, ...records.split("/"), "packets");
  const campaign = input.parent ? await campaignChild(cwd, records, input.parent, input.campaignTarget) : undefined;
  if (input.request !== undefined) {
    const made = await requestedWork(cwd, records, input.request);
    if (made) return made;
  }
  try {
    for (const entry of input.request !== undefined ? [] : await readdir(packetsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".staging-")) continue;
      const match = /^(CP-\d{4})-(.+)$/.exec(entry.name);
      if (!match?.[1]) continue;
      const packetPath = path.join(packetsRoot, entry.name, "packet.yaml");
      const existing = parse(await readFile(packetPath, "utf8")) as Packet & {
        "x-work-type"?: string;
      };
      if (existing.title === input.title && existing.type === input.type &&
          existing.lane === lane && existing["x-work-type"] === input.workType &&
          existing.purpose === input.purpose && existing.improvement === input.improvement) {
        const branch = `tenet/${entry.name}`;
        await git(["switch", branch], { cwd });
        const identity = await selectedWork(cwd, existing.id);
        return {
          result: {
            ...shared(identity),
            branch,
          },
          findings: [{
            ...issue("TN-WORK-DUPLICATE", `Branch ${branch} already contains ${existing.id}.`, "None needed."),
            severity: "warning",
          }],
        };
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  // A request has one link to its work, shared by every working copy and kept after creation.
  const requestLink = input.request === undefined ? undefined : path.join(
    path.resolve(cwd, (await git(["rev-parse", "--git-common-dir"], { cwd })).trim()),
    "tenet", "runs", "new", `request-${input.request.slice("sha256:".length)}.json`);
  const recovery = requestLink ? await linkedIntent(requestLink, input, lane) : await matchingCreationIntent(cwd, {
    title: input.title,
    type: input.type,
    workType: input.workType,
    lane,
    ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
    ...(input.improvement !== undefined ? { improvement: input.improvement } : {}),
  });
  const dirty = await dirtyTracked(cwd);
  const recoveryRelative = recovery
    ? path.relative(cwd, recovery.filename).replaceAll("\\", "/")
    : undefined;
  const recoveryStaging = recovery
    ? `${records}/packets/.staging-${recovery.value.ulid}`
    : undefined;
  const knownPackets = new Map<string, Promise<boolean>>();
  const unexpectedDirty: string[] = [];
  for (const entry of dirty) {
    if (input.allowedDirty?.some((allowed) => {
      const prefix = allowed.replaceAll("\\", "/").replace(/\/+$/, "");
      return entry.path === prefix || entry.path.startsWith(`${prefix}/`);
    })) continue;
    if (entry.path === ".tenet/runs/new/.lock" || entry.path.startsWith(".tenet/runs/new/.lock.stale-") ||
        entry.path.startsWith(".tenet/runs/new/.lock.owner-")) continue;
    if (entry.path === recoveryRelative || (recoveryStaging && entry.path.startsWith(recoveryStaging + "/"))) continue;
    const folder = entry.path.split("/").slice(0, records.split("/").length + 2).join("/");
    if (entry.untracked && isIntakeRecord(records, entry.path)) continue;
    if (entry.untracked) {
      let known = knownPackets.get(folder);
      if (!known) {
        known = createdPacketDirt(cwd, records, entry.path);
        knownPackets.set(folder, known);
      }
      if (await known) continue;
    }
    unexpectedDirty.push(entry.path);
  }
  if (unexpectedDirty.length > 0) {
    throw issue(
      "TN-WORK-STALE",
      `Working tree has uncommitted changes: ${unexpectedDirty.join(", ")}.`,
      `Commit or stash the changes, then run ${input.rerun ?? "tenet new"}${input.rerun ? " again" : ""}.`,
    );
  }
  const slug = recovery?.value.slug ?? slugFor(input.title);
  let alias = recovery?.value.alias ?? await nextAlias(cwd, records, slug, input.title);
  let branch = recovery?.value.branch ?? `tenet/${alias}-${slug}`;
  let branchExists = await optionalGit(["show-ref", "--verify", `refs/heads/${branch}`], cwd);
  while (branchExists && !recovery) {
    if (!await branchHasPacket(cwd, branch, alias, records)) throw await strayBranch(cwd, branch, alias, input.title);
    alias = await nextAlias(cwd, records, slug, input.title);
    branch = `tenet/${alias}-${slug}`;
    branchExists = await optionalGit(["show-ref", "--verify", `refs/heads/${branch}`], cwd);
  }
  if (requestLink && recovery && await linkedWorktree(cwd, branch)) {
    throw await strayBranch(cwd, branch, alias, input.title);
  }
  const baseRef = recovery?.value.base ??
    input.base ??
    await optionalGit(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd);
  if (!baseRef) {
    throw issue("TN-USAGE-WORK", "No default base branch is available.", "Pass --base <branch> or run git remote set-head origin --auto.");
  }
  const baseCommit = recovery?.value.base_commit ??
    await git(["rev-parse", "--verify", `${baseRef}^{commit}`], { cwd }).then((value) => value.trim());
  if (!baseCommit) {
    throw issue("TN-USAGE-WORK", "The requested base commit is missing.", "Pass a valid --base <branch>.");
  }
  const id = recovery?.value.ulid ?? ulid(options.now?.() ?? new Date());
  const intentPath = requestLink ?? path.join(cwd, ".tenet", "runs", "new", `${id}.json`);
  const intent: CreationIntent = recovery?.value ?? {
    ulid: id, alias, slug, title: input.title, type: input.type, work_type: input.workType,
    lane, base: baseRef, base_commit: baseCommit, branch,
    ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
    ...(input.improvement !== undefined ? { improvement: input.improvement } : {}),
    ...(input.request !== undefined ? { request: input.request } : {}),
  };
  if (!recovery) await writeAtomic(intentPath, JSON.stringify(intent, null, 2) + "\n");
  const switchArgs: string[] = branchExists
    ? ["switch", branch]
    : ["switch", "-c", branch, baseCommit];
  await git(switchArgs, { cwd });

  const target = path.join(cwd, ...records.split("/"), "packets", `${alias}-${slug}`);
  const staging = path.join(cwd, ...records.split("/"), "packets", `.staging-${id}`);
  if (recovery) {
    await rm(staging, { recursive: true, force: true });
    const recoveredPacket = await readFile(path.join(target, "packet.yaml"), "utf8").catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    if (recoveredPacket !== undefined) {
      const packet = parse(recoveredPacket) as Packet & { "x-ulid"?: string; "x-work-type"?: string };
      if (packet.id === alias && packet["x-ulid"] === id &&
          packet.title === input.title && packet["x-work-type"] === input.workType &&
          packet.purpose === input.purpose && packet.improvement === input.improvement) {
        if (!requestLink) await rm(intentPath, { force: true });
        const identity = await selectedWork(cwd, id);
        return {
          result: { ...shared(identity), next: await nextSummary(identity, []), branch },
          findings: [{
            ...issue("TN-WORK-DUPLICATE", `Branch ${branch} already contains ${id}.`, "None needed."),
            severity: "warning",
          }],
        };
      }
    }
  }
  const now = options.now?.() ?? new Date();
  const actor = options.actor ?? await actorFor(cwd);
  const event: Event = {
    id,
    prev: [],
    type: "work.created",
    work: alias,
    time: utcSeconds(now),
    by: actor,
    data: { station: "intake", lane, type: input.type, work_type: input.workType, ...factoryPurpose(input),
      ...(campaign ? { parent_campaign: campaign.campaign.id, ...(campaign.target ? { campaign_target: campaign.target } : {}) } : {}),
      ...(input.request !== undefined ? { request: input.request } : {}) },
  };
  try {
    await mkdir(path.join(staging, "events"), { recursive: true });
    const packet: Packet & {
      "x-ulid": string;
      "x-work-type": string;
      "x-base": string;
      "x-base-commit": string;
    } = {
      id: alias,
      "x-ulid": id,
      "x-work-type": input.workType,
      "x-base": baseRef,
      "x-base-commit": baseCommit,
      title: input.title,
      type: input.type as Packet["type"],
      ...factoryPurpose(input),
      lane: lane as Exclude<Packet["lane"], null | undefined>,
      priority: "standard",
      stage: "intake",
      status: "active",
      levels: ["L3", "L4"],
      source: null,
      ...(campaign ? { "x-parent-campaign": campaign.campaign.id, ...(campaign.target ? { campaign_target: campaign.target } : {}) }
        : input.parent ? { blocked_by: [input.parent] } : {}),
      appetite: { agent_hours: 0, sessions: 0, owner_minutes: 0 },
      spent: { agent_hours: 0, sessions: 0, owner_minutes: 0 },
      history: [{ at: utcMinute(now), to: "intake", by: actor, reason: "created by tenet new" }],
    };
    await writeAtomic(path.join(staging, "packet.yaml"), stringify(packet, { lineWidth: 0 }));
    await writeAtomic(path.join(staging, "definition.md"), `# ${alias} definition · ${input.title}\n\n## Intent\n\nDefine the approved work here.\n`);
    await writeAtomic(path.join(staging, "tasks.yaml"), "tasks: []\n");
    await writeAtomic(path.join(staging, "log.md"), `# ${alias} log\n\n- Created ${utcSeconds(now)}.\n`);
    await writeAtomic(path.join(staging, "events", id + ".json"), JSON.stringify(event, null, 2) + "\n");
    await rename(staging, target);
    if (!requestLink) await rm(intentPath, { force: true });
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  const identity = await selectedWork(cwd, id);
  return {
    result: {
      ...shared(identity, [id]),
      next: await nextSummary(identity, [event]),
      branch,
    },
    findings: [],
  };
}

/** One request disposition, serialized with work creation so an admission sees a finished creation. */
export async function workIntake(
  input: IntakeInput,
  options: WorkContext = {},
): Promise<OperationResult<IntakeResult>> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  return withNewLock(cwd, async () => {
    const { result, duplicate: earlier } = await appendDisposition(
      cwd, input, options.actor ?? await actorFor(cwd), options.now?.() ?? new Date());
    return {
      result,
      findings: earlier === undefined ? [] : [{
        ...issue("TN-WORK-DUPLICATE", `Already recorded as ${earlier}; nothing new was written.`, "None needed."),
        severity: "warning" as const,
      }],
    };
  });
}

export async function workStatus(
  selector: string | undefined,
  options: WorkContext = {},
): Promise<{ work: ReturnType<typeof projectWork>; next: unknown; open_requests: unknown[]; leases: unknown[]; conflicts: unknown[] }> {
  const { identity, events } = await readWork(selector, options);
  const now = (options.now?.() ?? new Date()).toISOString();
  const answered = new Set(events
    .filter((event) => event.type === "decision.made")
    .map((event) => event.data?.request).filter((value): value is string => typeof value === "string"));
  const openRequests = events
    .filter((event) => event.type === "decision.requested" && !answered.has(event.id))
    .map((event) => ({
      id: event.id,
      name: event.data?.name ?? "decision",
      options: event.data?.options ?? [],
    }));
  const policy = await loadPolicy({ cwd: identity.cwd });
  const step = await firstLoopStep(policy, identity.packet.stage, identity.packet.lane);
  const next = projectNextActions(projectWork(identity.packet), events, undefined, undefined, step?.id);
  return {
    work: projectWork(identity.packet),
    next,
    open_requests: openRequests,
    leases: activeLeases(events, now),
    conflicts: [],
  };
}

export function workNext(
  input: WorkNextInput,
): Promise<{ records_revision: string | null; work: ReturnType<typeof projectWork>; next_actions: ReturnType<typeof projectNextActions> }>;
export function workNext(
  selector?: string,
  options?: WorkContext,
): Promise<{ records_revision: string | null; work: ReturnType<typeof projectWork>; next_actions: ReturnType<typeof projectNextActions> }>;
export async function workNext(
  selectorOrInput: string | WorkNextInput | undefined,
  options: WorkContext = {},
): Promise<{ records_revision: string | null; work: ReturnType<typeof projectWork>; next_actions: ReturnType<typeof projectNextActions> }> {
  const input = typeof selectorOrInput === "object" ? selectorOrInput : undefined;
  const selector = input !== undefined
    ? input.work
    : typeof selectorOrInput === "string" ? selectorOrInput : undefined;
  const effectiveOptions = input ?? options;
  const { identity, events } = await readWork(selector, effectiveOptions);
  let card: Record<string, unknown> | undefined;
  try {
    card = JSON.parse(await readFile(path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "card.json"), "utf8")) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const policy = await loadPolicy({ cwd: identity.cwd });
  const limit = policy.stop?.failing_evaluations ?? 3;
  const step = await firstLoopStep(policy, identity.packet.stage, identity.packet.lane);
  const projected = projectWorkNext(
    identity.packet,
    events,
    await optionalGit(["rev-parse", "--verify", "refs/tenet/records^{commit}"], identity.cwd),
    card,
    await optionalGit(["rev-parse", "--verify", "HEAD^{commit}"], identity.cwd),
    limit,
    step?.id,
  );
  return withDefinitionRequest(identity, events, await defineNext(identity, events, projected));
}

export async function workCriteriaBinding(
  selector: string | undefined,
  options: WorkContext = {},
): Promise<{ definition_digest: string; criteria_digest: string }> {
  const { identity } = await readWork(selector, options);
  const binding = await criteriaBinding(identity);
  return { definition_digest: binding.definition_digest, criteria_digest: binding.criteria_digest };
}

export async function taskDone(
  selector: string | undefined,
  taskId: string,
  options: WorkContext = {},
): Promise<SharedOperation> {
  const { identity, events } = await readWork(selector, options);
  refuseQuickPullRequestMutation(identity, "task done");
  const tasksPath = path.join(identity.directory, "tasks.yaml");
  const raw = parse(await readFile(tasksPath, "utf8")) as { tasks?: Array<{ id?: unknown }> };
  const ids = raw.tasks?.map((task) => task.id);
  if (!ids?.includes(taskId)) {
    throw issue("TN-USAGE-WORK", `Unknown task ${taskId}.`, "Choose an id from tasks.yaml.");
  }
  const existing = events.find((event) =>
    event.type === "work.changed" && Array.isArray(event.data?.tasks_done) &&
    event.data.tasks_done.includes(taskId));
  if (existing) return duplicate(existing.id, { ...shared(identity), next: await nextSummary(identity, events) });
  const event = await appendWorkEvent(identity, "work.changed", { tasks_done: [taskId] }, options);
  return {
    result: { ...shared(identity, [event.id]), next: await nextSummary(identity, [...events, event]) },
    findings: [],
  };
}

export async function workClose(
  selector: string | undefined,
  input: { cancel?: boolean; supersede?: string; reason?: string },
  options: WorkContext = {},
): Promise<SharedOperation> {
  const { identity, events } = await readWork(selector, options);
  refuseQuickPullRequestMutation(identity, "close");
  const replayed = replay(events, { work: identity.packet.id }, (options.now?.() ?? new Date()).toISOString());
  const existing = replayed.state?.endpoint
    ? events.find((event) => event.type === "work.closed")
    : undefined;
  if (existing) return duplicate(existing.id, shared(identity));
  const policy = await loadPolicy({ cwd: identity.cwd });
  const actor = options.actor ?? await actorFor(identity.cwd);
  const currentSubject = await subject(
    "HEAD",
    { records_dir: policy.paths.records },
    { cwd: identity.cwd },
  );
  const workId = projectWork(identity.packet).id;
  let endpoint: Packet["endpoint"];
  let status: Packet["status"];
  const stationBoundary = [...events].reduce((latest, event) => {
    if ((event.type !== "work.created" && event.type !== "work.moved") ||
        event.data?.station !== identity.packet.stage) return latest;
    const time = Date.parse(event.time ?? "");
    return Number.isFinite(time) ? Math.max(latest, time) : latest;
  }, Number.NEGATIVE_INFINITY);
  const decidingGate = events
    .filter((event) => event.type === "gate" &&
      (event.data?.station === undefined || event.data.station === identity.packet.stage) &&
      Date.parse(event.time ?? "invalid") >= stationBoundary)
    .sort((left, right) => (Date.parse(left.time ?? "") - Date.parse(right.time ?? "")) ||
      left.id.localeCompare(right.id))
    .at(-1);
  const closeDecision = events.find((event) =>
    event.type === "decision.made" && event.data?.name === "close-work" &&
    event.data?.target === workId &&
    (event.data?.subject as { digest?: unknown } | undefined)?.digest === currentSubject.digest &&
    event.data?.option === "implemented-unverified");
  if (input.cancel) {
    endpoint = "cancelled";
    status = "cancelled";
  } else if (input.supersede) {
    endpoint = "superseded";
    status = "superseded";
  } else if (decidingGate?.data?.verdict === "human gate") {
    throw issue(
      "TN-WORK-STALE",
      "The deciding evaluation is still pending.",
      "Wait for the gate to finish before closing the work.",
    );
  } else if (identity.packet.stage === "integrate" && decidingGate?.data?.verdict === "advance") {
    endpoint = "integrated";
    status = "done";
  } else if (identity.packet.stage === "verify" && decidingGate?.data?.verdict === "advance") {
    endpoint = "checked";
    status = "done";
  } else if (closeDecision) {
    endpoint = "implemented-unverified";
    status = "done";
  } else {
    throw issue(
      "TN-WORK-STALE",
      "No close decision or current gate makes this evaluation terminal.",
      "Wait for verify/integrate proof, or record an authorized close-work decision.",
    );
  }
  if (input.cancel || input.supersede) {
    if (actor !== policy.owners?.[0]?.name) {
      throw issue("TN-WORK-AUTHORITY", `${actor} cannot close work without a decision.`, "Ask the Owner to decide.");
    }
  }
  if (input.cancel || input.supersede) {
    await appendWorkEvent(identity, "decision.made", {
      kind: "choose",
      name: "close-work",
      target: workId,
      subject: currentSubject,
      option: input.cancel ? "cancelled" : "superseded",
      ...(input.supersede ? { supersedes: input.supersede } : {}),
    }, { ...options, actor });
  }
  const verifiedClose = (endpoint === "checked" || endpoint === "integrated") &&
    decidingGate?.by === "tenet-recorder" && await recorderCloseProof(identity.cwd, decidingGate);
  const closure = await appendWorkEvent(identity, "work.closed", {
    station: "close",
    endpoint,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(() => {
      const promises = promoteContinuingPromises(events, {
        work: identity.packet.id,
        time: utcSeconds(options.now?.() ?? new Date()), data: { endpoint },
      }, verifiedClose);
      return promises.length ? { "x-continuing-promises": promises } : {};
    })(),
  }, { ...options, actor });
  const updated = await updatePacket(identity, (document) => {
    document.setIn(["stage"], "close");
    document.setIn(["status"], status);
    document.setIn(["endpoint"], endpoint);
    document.addIn(["history"], {
      at: utcMinute(options.now?.() ?? new Date()),
      from: identity.packet.stage,
      to: "close",
      by: actor,
      ...(input.reason ? { reason: input.reason } : {}),
      endpoint,
    });
    if (input.supersede) document.setIn(["superseded_by"], input.supersede);
  });
  return {
    result: { work: projectWork(updated), events: [closure.id], next: null },
    findings: [],
  };
}

export async function workLease(
  selector: string | undefined,
  input: { paths?: string[]; minutes?: number },
  options: WorkContext = {},
): Promise<SharedOperation & { result: MutationResult & { lease: { id: string; expires: string } } }> {
  const { identity, events } = await readWork(selector, options);
  refuseQuickPullRequestMutation(identity, "lease");
  const minutes = input.minutes ?? 30;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240) {
    throw issue("TN-USAGE-WORK", "Lease minutes must be an integer from 1 to 240.", "Pass --minutes between 1 and 240.");
  }
  const now = options.now?.() ?? new Date();
  const actor = options.actor ?? await actorFor(identity.cwd);
  const active = activeLeases(events, now.toISOString());
  const own = active.findLast((lease) => lease.by === actor);
  const paths = input.paths?.map((entry) => entry.replaceAll("\\", "/"));
  const fence = own
    ? events.find((event) => event.id === own.event_id)?.data?.fence ?? own.event_id
    : null;
  const event = await appendWorkEvent(identity, "lease.taken", {
    owner: actor,
    expires_at: new Date(now.getTime() + minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    strength: "advisory",
    ...(paths ? { paths } : {}),
    ...(own ? { renews: own.event_id } : {}),
    fence,
  }, { ...options, actor });
  const resultEvents = [event.id];
  if (own) {
    const released = await appendWorkEvent(identity, "lease.released", { lease_event: own.event_id }, { ...options, actor });
    resultEvents.push(released.id);
  }
  const warnings: Finding[] = [];
  for (const lease of active.filter((item) => item.by !== actor)) {
    warnings.push({
      ...issue(
        "TN-WORK-LEASE",
        `${lease.by ?? "another actor"} holds a lease on ${lease.paths?.join(", ") ?? "the whole work"} until ${lease.expires_at}.`,
        "Coordinate with the lease owner, or wait for expiry.",
      ),
      severity: "warning",
    });
  }
  return {
    result: {
      ...shared(identity, resultEvents),
      lease: { id: event.id, expires: String(event.data?.expires_at) },
    },
    findings: warnings,
  };
}

export async function workRelease(
  selector: string | undefined,
  leaseId: string,
  options: WorkContext = {},
): Promise<SharedOperation> {
  const { identity, events } = await readWork(selector, options);
  refuseQuickPullRequestMutation(identity, "release");
  const take = events.find((event) => event.id === leaseId && event.type === "lease.taken");
  if (!take) throw issue("TN-WORK-STALE", `Lease ${leaseId} was not found.`, "Pass the lease take ID.");
  const actor = options.actor ?? await actorFor(identity.cwd);
  if (take.by !== actor && take.data?.owner !== actor) {
    throw issue("TN-WORK-AUTHORITY", `${actor} cannot release another actor's lease.`, "Ask the lease owner to release it.");
  }
  const existing = events.find((event) =>
    event.type === "lease.released" && event.data?.lease_event === leaseId);
  if (existing) return duplicate(existing.id, shared(identity));
  const event = await appendWorkEvent(identity, "lease.released", { lease_event: leaseId }, { ...options, actor });
  return { result: shared(identity, [event.id]), findings: [] };
}

export async function workDecide(
  selector: string | undefined,
  requestId: string,
  option: string,
  reason: string | undefined,
  options: WorkContext = {},
): Promise<SharedOperation> {
  const { identity, events } = await readWork(selector, options);
  const request = events.find((event) => event.id === requestId && event.type === "decision.requested");
  const explicitReply = request?.data?.reply;
  const choices = Array.isArray(request?.data?.options) ? request.data.options : [];
  const choiceIndex = choices.indexOf(option);
  const reply = typeof explicitReply === "string"
    ? explicitReply
    : option === "approve"
      ? "/tenet approve"
      : /^[1-9]\d*$/.test(option)
        ? `/tenet pick ${option}`
        : choiceIndex >= 0
          ? `/tenet pick ${choiceIndex + 1}`
          : `/tenet pick <n> for "${option}"`;
  refuseQuickPullRequestMutation(
    identity,
    "decide",
    `Post \`${reply}\` on the pull request; quick-work decisions are not recorded locally.`,
  );
  if (!request) throw issue("TN-WORK-STALE", `Decision request ${requestId} is open nowhere.`, "Choose an open request from tenet status.");
  const answered = events.find((event) =>
    event.type === "decision.made" && event.data?.request === requestId);
  if (answered) return duplicate(answered.id, shared(identity));
  const requestChoices = Array.isArray(request.data?.options) ? request.data.options : [];
  if (!requestChoices.includes(option)) {
    throw issue("TN-WORK-AUTHORITY", `${option} is not one of this request's options.`, "Choose a listed option.");
  }
  const policy = await loadPolicy({ cwd: identity.cwd });
  const actor = options.actor ?? await actorFor(identity.cwd);
  const name = String(request.data?.name ?? "decision");
  const requestedKind = request.data?.kind;
  const kind = requestedKind === "approve" || requestedKind === "waive" ||
      requestedKind === "choose" || requestedKind === "delegate" || requestedKind === "resolve"
    ? requestedKind
    : decisionKind(name);
  const owners = new Set((policy.owners ?? []).flatMap((owner) => [owner.name, owner.id]));
  const promiseOwner = (name === "replace-promise" || name === "retire-promise") &&
    (policy.owners ?? []).some((owner) => owner.forge_accounts?.some((account) => sameLogin(account, actor)));
  const packAllowsLocal = request.data?.proof === "local";
  const rawAllowedActors = request.data?.allowed_actors;
  const requestedEvaluation = request.data?.evaluation ?? request.data?.evaluation_id;
  if (rawAllowedActors !== undefined &&
      (!Array.isArray(rawAllowedActors) ||
       rawAllowedActors.some((entry) => typeof entry !== "string" || entry.length === 0))) {
    throw issue(
      "TN-WORK-STALE",
      `Decision request ${request.id} has invalid actor rights.`,
      "Regenerate the request with a list of allowed actor IDs or names.",
    );
  }
  const allowedActors = Array.isArray(rawAllowedActors)
    ? new Set(rawAllowedActors as string[])
    : undefined;
  if (allowedActors && !allowedActors.has(actor)) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `${actor} is not allowed to decide this request.`,
      "Have one of the request's allowed actors submit the decision.",
    );
  }
  const ownerSelfAcceptance = !["verify", "assure"].includes(policy.level ?? "") &&
    (owners.has(actor) || promiseOwner) && ["approve", "waive"].includes(kind) &&
    locallySelfAcceptableDecision(name, kind);
  if (packAllowsLocal && ["approve", "waive"].includes(kind) && !owners.has(actor) && !promiseOwner) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Only an Owner can answer a local ${kind} decision.`,
      "Have an Owner submit this decision.",
    );
  }
  if (packAllowsLocal &&
      (!Array.isArray(rawAllowedActors) || rawAllowedActors.length === 0 ||
       typeof request.data?.expires !== "string" && typeof request.data?.expires_at !== "string" ||
       request.data?.work !== identity.packet.id ||
       request.data?.station !== identity.packet.stage ||
       !validate("subject", request.data?.subject).ok ||
       typeof requestedEvaluation !== "string")) {
    throw issue(
      "TN-WORK-STALE",
      `Local decision request ${request.id} lacks complete work bindings.`,
      "Regenerate it with allowed actors, expiry, work, station, subject and evaluation.",
    );
  }
  if (packAllowsLocal && !["approve", "waive"].includes(kind) && !allowedActors) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Decision request ${request.id} has no local decision rights.`,
      "Name the allowed actors on the request before answering it.",
    );
  }
  if (!packAllowsLocal && !ownerSelfAcceptance) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `${actor} cannot decide this request locally at level ${policy.level}.`,
      "Post the request's forge reply.",
    );
  }
  let localSubject: Record<string, unknown> | undefined;
  let localEvaluation: string | undefined;
  if (packAllowsLocal) {
    let card: Record<string, unknown> | undefined;
    try {
      card = JSON.parse(await readFile(
        path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "card.json"),
        "utf8",
      )) as Record<string, unknown>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const nested = isObject(card?.card) ? card.card : undefined;
    localSubject = isObject(card?.subject) ? card.subject : undefined;
    localEvaluation = [card?.evaluation, card?.evaluation_id, nested?.evaluation, nested?.evaluation_id]
      .find((value): value is string => typeof value === "string");
    if (!localSubject || !validate("subject", localSubject).ok || !localEvaluation ||
        card?.work !== identity.packet.id ||
        jcs(request.data?.subject) !== jcs(localSubject) ||
        requestedEvaluation !== localEvaluation) {
      throw issue(
        "TN-WORK-STALE",
        `Decision request ${request.id} does not bind the current local proof card.`,
        "Open a fresh request from the current subject and evaluation.",
      );
    }
  }
  const now = options.now?.() ?? new Date();
  const expires = request.data?.expires ?? request.data?.expires_at;
  if (expires !== undefined && typeof expires !== "string") {
    throw issue(
      "TN-WORK-STALE",
      `Decision request ${request.id} has an invalid expiry.`,
      "Open a fresh decision request with a UTC expiry.",
    );
  }
  if (typeof expires === "string") {
    const expiry = Date.parse(expires);
    if (!Number.isFinite(expiry) || now.getTime() >= expiry) {
      throw issue(
        "TN-WORK-STALE",
        `Decision request ${request.id} expired at ${expires}.`,
        "Open a fresh decision request before replying.",
      );
    }
  }
  const binding = name === "approve-definition" ? await criteriaBinding(identity) : undefined;
  const capturedDefinition = request.data?.definition_digest;
  const capturedCriteria = request.data?.criteria_digest;
  if (binding &&
      (capturedDefinition !== binding.definition_digest ||
       capturedCriteria !== binding.criteria_digest)) {
    throw issue(
      "TN-WORK-STALE",
      `Decision request ${request.id} no longer binds the current definition.`,
      "Reopen the approval request for the current definition and criteria.",
    );
  }
  const evaluation = requestedEvaluation;
  if (evaluation !== undefined && !packAllowsLocal) {
    let card: Record<string, unknown> | undefined;
    try {
      card = JSON.parse(await readFile(
        path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "card.json"),
        "utf8",
      )) as Record<string, unknown>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const nested = isObject(card?.card) ? card.card : undefined;
    const current = card?.evaluation ?? card?.evaluation_id ?? nested?.evaluation ?? nested?.evaluation_id;
    if (typeof evaluation !== "string" || evaluation !== current) {
      throw issue(
        "TN-WORK-STALE",
        `Decision request ${request.id} does not bind the current evaluation.`,
        "Open a fresh request from the current proof card.",
      );
    }
  }
  let promiseDecision: ReturnType<typeof applyPromiseDecision> | undefined;
  if (name === "replace-promise" || name === "retire-promise") {
    const id = request.data?.promise ?? request.data?.promise_id;
    if (typeof id !== "string") throw issue("TN-WORK-STALE", "The promise decision has no promise ID.", "Bind the request to a promoted promise.");
    const promise = promotedPromise(events, id);
    if (!promise) throw issue("TN-WORK-STALE", `Promise ${id} is not promoted in this work.`, "Use a promoted promise ID.");
    const prior = events.find((event) => event.type === "decision.made" &&
      (event.data?.["x-continuing-promise"] as { promise?: string } | undefined)?.promise === id);
    if (prior) throw issue("TN-WORK-STALE", `Promise ${id} was already replaced or retired.`, "Use the current promise.");
    const replacement = isObject(request.data?.replacement) ? request.data.replacement : undefined;
    promiseDecision = applyPromiseDecision(promise, {
      name, kind, actor, at: utcSeconds(now), proof: { strength: "local" }, local: true, level: policy.level,
      owners: policy.owners ?? [],
      ...(replacement ? { replacement: replacement as { id: string; proving_cases: string[] } } : {}),
      evidence: await verifiedPromiseDecisionEvidence(identity.cwd, events, id),
    });
  }
  const event = await appendWorkEvent(identity, "decision.made", {
    kind,
    name,
    request: request.id,
    option,
    ...(packAllowsLocal ? {
      work: identity.packet.id,
      station: identity.packet.stage,
      subject: localSubject,
      evaluation: localEvaluation,
      expires,
    } : {}),
    ...(binding ? {
      definition_digest: binding.definition_digest,
      criteria_digest: binding.criteria_digest,
    } : {}),
    ...(typeof evaluation === "string" ? { evaluation } : {}),
    ...(reason ? { reason } : {}),
    ...(promiseDecision ? { "x-continuing-promise": promiseDecision } : {}),
    proof: {
      strength: "local",
      via: "cli",
      policy_revision: "HEAD",
      ...(ownerSelfAcceptance ? { self_accepted: true } : {}),
    },
  }, { ...options, actor });
  return { result: shared(identity, [event.id]), findings: [] };
}

const localApprovals = new Set([
  "change-policy",
  "widen-permission",
  "amend-vision",
  "release",
  "approve-spec-change",
  "approve-definition",
  "replace-proving-case",
  "retire-obligation",
  "campaign-approval",
  "campaign approval",
  "replace-promise",
  "retire-promise",
]);
const localWaivers = new Set([
  "accept-findings",
  "accept-risk",
  "override",
  "quarantine-check",
  "accept-health-regression",
]);

function decisionKind(name: string): "approve" | "waive" | "choose" {
  if (localWaivers.has(name)) return "waive";
  if (localApprovals.has(name)) return "approve";
  return "choose";
}

function locallySelfAcceptableDecision(
  name: string,
  kind: "approve" | "waive" | "choose" | "delegate" | "resolve",
): boolean {
  return kind === "approve"
    ? localApprovals.has(name)
    : kind === "waive" && localWaivers.has(name);
}

export async function workResolve(
  selector: string | undefined,
  keep: string,
  reason: string | undefined,
  options: WorkContext = {},
): Promise<SharedOperation> {
  const { identity, events } = await readWork(selector, options);
  refuseQuickPullRequestMutation(identity, "resolve");
  const heads = events.filter((event) => !events.some((other) => other.prev.includes(event.id))).map((event) => event.id);
  if (!heads.includes(keep)) throw issue("TN-WORK-STALE", `${keep} is not a competing head.`, "Pass --keep <event-id> from the conflict.");
  const conflict = "sha256:" + sha256(jcs([...heads].sort()));
  const answered = events.find((event) =>
    event.type === "decision.requested" &&
    event.data?.name === "resolve-conflict" &&
    event.data?.conflict_key === conflict &&
    event.data?.keep === keep);
  if (answered) return duplicate(answered.id, shared(identity));
  const event = await appendWorkEvent(identity, "decision.requested", {
    name: "resolve-conflict",
    options: ["keep", "revise", "stop"],
    conflict_key: conflict,
    keep,
    ...(reason ? { reason } : {}),
    proof: "forge-verified",
    reply: "/tenet pick 1",
  }, options);
  return {
    result: shared(identity, [event.id]),
    findings: [{
      ...issue("TN-WORK-AUTHORITY", "Conflict resolution is not decided locally.", "Post /tenet pick 1 on the forge request."),
      severity: "advise",
    }],
  };
}

export async function workEscalate(
  selector: string | undefined,
  reason: string,
  trigger: string | undefined,
  options: WorkContext = {},
): Promise<SharedOperation & { result: MutationResult & { report: string } }> {
  const { identity, events } = await readWork(selector, options);
  refuseQuickPullRequestMutation(identity, "escalate");
  const policy = await loadPolicy({ cwd: identity.cwd });
  const failureThreshold = policy.stop?.failing_evaluations ?? 3;
  if (trigger) {
    const gate = events.find((event) => event.id === trigger && event.type === "gate");
    const gateStation = typeof gate?.data?.station === "string"
      ? gate.data.station
      : identity.packet.stage;
    if (!gate || gateStation !== identity.packet.stage ||
        thresholdGate(events, gateStation, failureThreshold)?.id !== trigger) {
      throw issue(
        "TN-WORK-STALE",
        `Gate ${trigger} did not take station ${gateStation} to ${failureThreshold} distinct blocking evaluations.`,
        "Escalate manually, or pass the gate event that met the configured stop threshold.",
      );
    }
  }
  const key = `escalation:${identity.packet.id}:${identity.packet.stage}:${trigger ?? "manual:" + ulid(options.now?.() ?? new Date())}`;
  const existing = events.find((event) =>
    event.type === "decision.requested" && event.data?.key === key);
  if (existing) {
    return {
      ...duplicate(existing.id, shared(identity)),
      result: { ...shared(identity), report: "" },
    };
  }
  const kit = await loadKit(policy);
  const template = await readFile(path.join(kit.path, "templates", "escalation.md"), "utf8");
  const filename = path.join(identity.directory, "escalations", "escalation-" + sha256(key).slice(0, 16) + ".md");
  const report = template
    .replaceAll("{{work}}", identity.packet.id)
    .replaceAll("{{reason}}", reason)
    .replaceAll("{{station}}", identity.packet.stage);
  const actor = options.actor ?? await actorFor(identity.cwd);
  const metadata = Buffer.from(JSON.stringify({
    key,
    reason,
    station: identity.packet.stage,
    actor,
  }), "utf8").toString("base64url");
  const markedReport = `${report.endsWith("\n") ? report : report + "\n"}\n<!-- tenet:escalation ${metadata} -->\n`;
  await mkdir(path.dirname(filename), { recursive: true });
  await writeAtomic(filename, markedReport);
  const status = await appendWorkEvent(identity, "work.status", { status: "blocked", key }, { ...options, actor });
  const request = await appendWorkEvent(identity, "decision.requested", {
    name: "escalation",
    options: ["stop", "resume", "revise"],
    report: path.relative(identity.cwd, filename).replaceAll("\\", "/"),
    key,
  }, { ...options, actor });
  const packet = await updatePacket(identity, (document) => {
    document.setIn(["status"], "blocked");
    document.addIn(["history"], {
      at: utcMinute(options.now?.() ?? new Date()), to: "blocked", by: actor, reason,
    });
  });
  return {
    result: {
      work: projectWork(packet),
      events: [status.id, request.id],
      next: { who: "Owner", action: "decide", command: `tenet decide --work ${packet.id}` },
      report: path.relative(identity.cwd, filename).replaceAll("\\", "/"),
    },
    findings: [],
  };
}

export async function workResume(
  selector: string | undefined,
  options: WorkContext = {},
): Promise<SharedOperation & { result: MutationResult & { actions: Array<{ effect: string; state: string; action: string }> } }> {
  const { identity, events } = await readWork(selector, options);
  refuseQuickPullRequestMutation(identity, "resume");
  const actions: Array<{ effect: string; state: string; action: string }> = [];
  const appended: string[] = [];
  let currentPacket = identity.packet;
  const journalDirectory = path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "journal");
  let journals: string[] = [];
  try {
    journals = (await readdir(journalDirectory)).filter((name) => name.endsWith(".json")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  for (const filename of journals) {
    const content = JSON.parse(await readFile(path.join(journalDirectory, filename), "utf8")) as {
      result?: Record<string, unknown>;
      result_path?: unknown;
      events?: Event[];
    };
    if (isObject(content.result) && typeof content.result_path === "string") {
      const resultsRoot = portable(identity.cwd, path.join(identity.cwd, ".tenet", "runs", identity.packet.id, "results"));
      const relative = content.result_path.replaceAll("\\", "/");
      const step = content.result.step;
      const attempt = content.result.attempt;
      if (path.posix.dirname(relative) !== resultsRoot ||
          typeof step !== "string" ||
          !Number.isInteger(attempt) ||
          !path.posix.basename(relative).endsWith(`-${step}-${String(attempt)}.json`)) {
        throw issue("TN-WORK-STALE", "The accepted-result journal names an invalid result path.", "Restore the canonical acceptance journal.");
      }
      const target = await confine(relative, identity.cwd);
      const text = JSON.stringify(content.result, null, 2) + "\n";
      const existing = await readFile(target, "utf8").catch((error) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      });
      if (existing !== undefined && existing !== text) {
        throw issue("TN-EV-DUP", "The accepted result has conflicting bytes.", "Keep the canonical journal result.");
      }
      if (existing === undefined) {
        await mkdir(path.dirname(target), { recursive: true });
        await writeAtomic(target, text);
      }
    }
    for (const event of content.events ?? []) {
      const target = path.join(identity.directory, "events", event.id + ".json");
      try {
        await stat(target);
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await mkdir(path.dirname(target), { recursive: true });
      await writeAtomic(target, JSON.stringify(event, null, 2) + "\n");
      appended.push(event.id);
    }
    actions.push({ effect: "accepted-result", state: "journal", action: "finish-appending" });
  }
  let escalationEvents = await packetEvents(identity);
  const escalationDirectory = path.join(identity.directory, "escalations");
  let reports: string[] = [];
  try {
    reports = (await readdir(escalationDirectory)).filter((name) => name.endsWith(".md")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  for (const name of reports) {
    const filename = path.join(escalationDirectory, name);
    const text = await readFile(filename, "utf8");
    const encoded = /<!-- tenet:escalation ([A-Za-z0-9_-]+) -->/.exec(text)?.[1];
    if (!encoded) continue;
    let marker: unknown;
    try {
      marker = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as unknown;
    } catch {
      throw issue("TN-WORK-STALE", `Escalation report ${name} has invalid recovery data.`, "Regenerate the escalation report.");
    }
    if (!isObject(marker) || typeof marker.key !== "string" ||
        !marker.key.startsWith(`escalation:${identity.packet.id}:`) ||
        typeof marker.reason !== "string" || typeof marker.station !== "string") {
      throw issue("TN-WORK-STALE", `Escalation report ${name} has invalid recovery data.`, "Regenerate the escalation report.");
    }
    const key = marker.key;
    const actor = typeof marker.actor === "string"
      ? marker.actor
      : options.actor ?? await actorFor(identity.cwd);
    let status = escalationEvents.find((event) =>
      event.type === "work.status" && event.data?.key === key);
    let request = escalationEvents.find((event) =>
      event.type === "decision.requested" && event.data?.key === key);
    const needsRecovery = !status || !request;
    if (!status) {
      status = await appendWorkEvent(identity, "work.status", { status: "blocked", key }, {
        ...options,
        actor,
      });
      escalationEvents.push(status);
      appended.push(status.id);
    }
    if (!request) {
      request = await appendWorkEvent(identity, "decision.requested", {
        name: "escalation",
        options: ["stop", "resume", "revise"],
        report: portable(identity.cwd, filename),
        key,
      }, { ...options, actor });
      escalationEvents.push(request);
      appended.push(request.id);
    }
    if (needsRecovery) {
      currentPacket = await updatePacket(identity, (document) => {
        if (identity.packet.status !== "blocked") document.setIn(["status"], "blocked");
        document.addIn(["history"], {
          at: utcMinute(options.now?.() ?? new Date()),
          to: "blocked",
          by: actor,
          reason: marker.reason,
        });
      });
      actions.push({ effect: "escalation", state: "report", action: "finish-appending" });
    }
  }
  const runnerReceipt = path.join(identity.cwd, ".tenet", "runner", "works", identity.packet.id + ".json");
  let runnerReserved = false;
  try {
    const receipt = JSON.parse(await readFile(runnerReceipt, "utf8")) as unknown;
    if (!isObject(receipt)) throw new Error("runner receipt is not an object");
    runnerReserved = true;
    actions.push({ effect: "runner", state: "receipt", action: "none" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const now = options.now?.() ?? new Date();
  const releasedLeases = new Set(
    escalationEvents
      .filter((event) => event.type === "lease.released")
      .map((event) => event.data?.lease_event),
  );
  const currentTake = escalationEvents.filter((event) =>
    event.type === "lease.taken" &&
    !releasedLeases.has(event.id) &&
    event.time !== undefined && Date.parse(event.time) <= now.getTime()).at(-1);
  if (currentTake && typeof currentTake.data?.expires_at === "string" &&
      Date.parse(currentTake.data.expires_at) <= now.getTime()) {
    actions.push({ effect: "lease", state: "expired", action: "take-a-lease" });
  }
  if (escalationEvents.some((event) => event.type === "decision.requested" &&
      !escalationEvents.some((other) => other.type === "decision.made" && other.data?.request === event.id))) {
    actions.push({ effect: "request", state: "open", action: "decide" });
  }
  if (!runnerReserved) actions.push({ effect: "host", state: "not-launched", action: "none" });
  return {
    result: {
      work: projectWork(currentPacket),
      events: appended,
      next: await nextSummary({ ...identity, packet: currentPacket }, escalationEvents),
      actions,
    },
    findings: [],
  };
}

export async function workInspect(
  selector: string | undefined,
  options: WorkContext = {},
): Promise<Record<string, unknown>> {
  const { identity, events } = await readWork(selector, options);
  const claims = events.filter((event) => event.type === "claim.stated").map((event) => event.data);
  const decisions = events.filter((event) => event.type === "decision.made" || event.type === "decision.requested");
  const runs = events.filter((event) => event.type.startsWith("run."));
  let pins: unknown[] = [];
  try {
    pins = await Promise.all((await readdir(path.join(identity.directory, "pins")))
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => JSON.parse(await readFile(path.join(identity.directory, "pins", name), "utf8"))));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return {
    work: projectWork(identity.packet),
    events,
    claims,
    decisions,
    leases: activeLeases(events, (options.now?.() ?? new Date()).toISOString()),
    runs,
    pins,
  };
}

const runIdentifier = /^[A-Za-z0-9](?:[A-Za-z0-9_.:@/+-]{0,255})$/;
const digestReference = /^sha256:[a-f0-9]{64}$/;
const hostVersion = /^(?:unknown|[0-9]+\.[0-9]+\.[0-9]+)$/;
const secretMarker = /api[-_]?key|token|secret|password|passwd|credential|authorization|bearer|gh[pousr]_|github_pat_|xox[baprs]-|sk-[A-Za-z0-9]|npm_|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\./i;
const runStates = ["running", "done", "failed", "cancelled"] as const;
const adapters = ["claude-code", "copilot-cli", "command"] as const;
const platforms = [
  "aix",
  "android",
  "darwin",
  "freebsd",
  "haiku",
  "linux",
  "openbsd",
  "sunos",
  "win32",
  "cygwin",
  "netbsd",
] as const;

function runMetadataValue(
  type: string,
  field: string,
  value: unknown,
  pattern: RegExp,
  allowOpaque = false,
): string {
  const text = typeof value === "string" ? value : "";
  const opaque = text.split(/[-_.:@/ ]/).some((part) =>
    part.length >= 16 && /^[A-Za-z0-9]+$/.test(part));
  if (typeof value !== "string" || value.length === 0 || !pattern.test(value) ||
      secretMarker.test(value) || opaque && !allowOpaque) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} field ${field} is not a documented semantic value.`,
      "Use the field's identifier, enum, digest, timestamp, path or reference grammar, never opaque text.",
    );
  }
  return value;
}

function runMetadataEnum(type: string, field: string, value: unknown, values: readonly string[]): string {
  if (typeof value !== "string" || !values.includes(value)) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} field ${field} is not a supported enum value.`,
      `Use one of: ${values.join(", ")}.`,
    );
  }
  return value;
}

function runMetadataRunId(type: string, field: string, value: unknown): string {
  return runMetadataValue(type, field, value, runIdentifier, true);
}

function runMetadataText(
  type: string,
  field: string,
  value: unknown,
  allowOpaque = false,
): string {
  if (typeof value !== "string" || [...value].length === 0 || [...value].length > 256 ||
      [...value].some((character) =>
        (character.codePointAt(0) ?? 0) < 32 ||
        (character.codePointAt(0) ?? 0) >= 127 && (character.codePointAt(0) ?? 0) <= 159) ||
      secretMarker.test(value) ||
      !allowOpaque && value.split(/[-_.:@/ ]/).some((part) =>
        part.length >= 16 && /^[A-Za-z0-9]+$/.test(part))) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} field ${field} is not bounded non-sensitive text.`,
      "Keep only short, non-secret structured metadata.",
    );
  }
  return value;
}

function runMetadataNumber(type: string, field: string, value: unknown, integer = false): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || integer && !Number.isInteger(value)) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} field ${field} is not a valid non-negative number.`,
      "Keep only bounded numeric run metadata in this field.",
    );
  }
  return value;
}

function runMetadataObject(
  type: string,
  field: string,
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (!isObject(value)) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} field ${field} is not an object.`,
      "Keep only the documented run metadata object.",
    );
  }
  const keys = Object.keys(value);
  const unexpected = keys.filter((key) => !allowed.includes(key));
  if (unexpected.length > 0) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} field ${field} contains unsupported keys: ${unexpected.sort().join(", ")}.`,
      "Keep only the fixed, non-sensitive run metadata fields.",
    );
  }
  return value;
}

function sanitizeRunUsage(type: string, value: unknown): Record<string, unknown> | null {
  if (value === null) return null;
  const usage = runMetadataObject(type, "usage", value, ["input_tokens", "output_tokens", "cost"]);
  const sanitized: Record<string, unknown> = {};
  for (const key of ["input_tokens", "output_tokens"] as const) {
    if (usage[key] !== undefined) {
      sanitized[key] = runMetadataNumber(type, `usage.${key}`, usage[key], true);
    }
  }
  if (usage.cost === undefined) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} usage has no cost.`,
      "Record the adapter usage cost with its status.",
    );
  }
  sanitized.cost = sanitizeRunCost(type, usage.cost);
  return sanitized;
}

function sanitizeRunCost(type: string, value: unknown): Record<string, string | number | null> {
  const cost = runMetadataObject(type, "cost", value, ["amount", "unit", "status", "basis"]);
  const status = runMetadataEnum(type, "cost.status", cost.status, ["known", "estimated", "unknown"]);
  const sanitized: Record<string, string | number | null> = { status };
  if (cost.amount === null) sanitized.amount = null;
  else sanitized.amount = runMetadataNumber(type, "cost.amount", cost.amount);
  if (cost.unit === null) sanitized.unit = null;
  else sanitized.unit = runMetadataText(type, "cost.unit", cost.unit);
  if (cost.basis !== undefined) {
    sanitized.basis = runMetadataValue(type, "cost.basis", cost.basis, runIdentifier);
  }
  if (status === "unknown") {
    if (sanitized.amount !== null || sanitized.unit !== null) {
      throw issue(
        "TN-WORK-AUTHORITY",
        `Run event ${type} unknown cost must use null amount and unit.`,
        "Set both amount and unit to null.",
      );
    }
  } else if (typeof sanitized.amount !== "number" || typeof sanitized.unit !== "string") {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} cost is incomplete.`,
      "Record a numeric amount and unit for a known or estimated cost.",
    );
  }
  if (status === "estimated" && sanitized.basis === undefined) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} estimated cost has no basis.`,
      "Name the pinned rate-table reference and date.",
    );
  }
  return sanitized;
}

function sanitizeRunActorChain(type: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.length !== 3) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} actor_chain does not contain runner, adapter and card.`,
      "Record exactly three actor references in runner order.",
    );
  }
  if (value[0] !== "runner") {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} actor_chain does not start with runner.`,
      "Record runner, adapter and card in that order.",
    );
  }
  const adapter = runMetadataEnum(type, "actor_chain[1]", value[1], adapters);
  const card = runMetadataValue(type, "actor_chain[2]", value[2], runIdentifier, true);
  return ["runner", adapter, card];
}

function sanitizeRunEnvironment(
  type: string,
  value: unknown,
): Record<string, string | boolean | null> {
  const environment = runMetadataObject(type, "environment", value, [
    "adapter",
    "host_version",
    "platform",
    "tested",
    "allow_untested",
    "usd_cap",
  ]);
  const sanitized: Record<string, string | boolean | null> = {
    adapter: runMetadataEnum(type, "environment.adapter", environment.adapter, adapters),
    host_version: runMetadataValue(type, "environment.host_version", environment.host_version, hostVersion),
    platform: runMetadataEnum(type, "environment.platform", environment.platform, platforms),
    usd_cap: environment.usd_cap === null
      ? null
      : runMetadataEnum(
          type,
          "environment.usd_cap",
          environment.usd_cap,
          ["declared", "unenforced"],
        ),
  };
  for (const key of ["tested", "allow_untested"] as const) {
    if (typeof environment[key] !== "boolean") {
      throw issue(
        "TN-WORK-AUTHORITY",
        `Run event ${type} field environment.${key} is not boolean.`,
        "Record true or false for the runner qualification flag.",
      );
    }
    sanitized[key] = environment[key];
  }
  return sanitized;
}

function sanitizeRunSubruns(type: string, value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value) || value.length > 64) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} subruns is not a bounded array.`,
      "Record at most 64 bounded subrun summaries.",
    );
  }
  return value.map((entry, index) => {
    const field = `subrun_summaries[${index}]`;
    const subrun = runMetadataObject(type, field, entry, [
      "step",
      "attempt",
      "assignment_digest",
    ]);
    const attempt = runMetadataNumber(type, `${field}.attempt`, subrun.attempt, true);
    if (attempt < 1) {
      throw issue(
        "TN-WORK-AUTHORITY",
        `Run event ${type} ${field}.attempt is not positive.`,
        "Record the positive assignment attempt.",
      );
    }
    return {
      step: runMetadataValue(type, `${field}.step`, subrun.step, runIdentifier),
      attempt,
      assignment_digest: runMetadataValue(
        type,
        `${field}.assignment_digest`,
        subrun.assignment_digest,
        digestReference,
        true,
      ),
    };
  });
}

function sanitizeRunData(type: keyof typeof runKeys, data: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === "session_url" || key === "preview_url") {
      const link = runLink(value, secretMarker);
      if (link === undefined) {
        throw issue("TN-WORK-AUTHORITY", `Run event ${type} field ${key} is not a safe URL.`,
          "Use HTTPS, or HTTP on localhost, without credentials, secret markers, matrix parameters, a query string or a fragment.");
      }
      sanitized[key] = link;
    }
    else if (key === "actor_chain") sanitized[key] = sanitizeRunActorChain(type, value);
    else if (key === "environment") sanitized[key] = sanitizeRunEnvironment(type, value);
    else if (key === "recovery_action") {
      sanitized[key] = runMetadataText(type, key, value, true);
    }
    else if (key === "usage") sanitized[key] = sanitizeRunUsage(type, value);
    else if (key === "cost") sanitized[key] = sanitizeRunCost(type, value);
    else if (key === "state") sanitized[key] = runMetadataEnum(type, key, value, runStates);
    else if (key === "subrun_summaries") sanitized[key] = sanitizeRunSubruns(type, value);
  }
  const actorChain = sanitized.actor_chain as string[] | undefined;
  const environment = sanitized.environment as Record<string, unknown> | undefined;
  if (actorChain && environment && actorChain[1] !== environment.adapter) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${type} actor_chain adapter does not match its environment.`,
      "Use the same supported adapter in both fields.",
    );
  }
  return sanitized;
}

const runKeys = {
  "run.started": new Set(["actor_chain", "environment", "session_url", "preview_url"]),
  "run.steered": new Set(["recovery_action", "session_url", "preview_url"]),
  "run.ended": new Set(["usage", "cost", "state", "subrun_summaries", "session_url", "preview_url"]),
} as const;
const requiredRunKeys = {
  "run.started": new Set(["actor_chain", "environment"] as const),
  "run.steered": new Set(["recovery_action"] as const),
  "run.ended": new Set(["usage", "cost", "state", "subrun_summaries"] as const),
} as const;

export function recordRun(input: RecordRunInput): Promise<SharedOperation>;
export function recordRun(
  selector: string | undefined,
  requestFile: string,
  options?: WorkContext,
): Promise<SharedOperation>;
export async function recordRun(
  selectorOrInput: string | RecordRunInput | undefined,
  requestFileOrOptions?: string,
  options: WorkContext = {},
): Promise<SharedOperation> {
  const input = typeof selectorOrInput === "object" ? selectorOrInput : undefined;
  const selector = input !== undefined
    ? input.work
    : typeof selectorOrInput === "string" ? selectorOrInput : undefined;
  const requestFile = input?.file ?? requestFileOrOptions;
  if (!requestFile) {
    throw issue("TN-USAGE-WORK", "A run request file is required.", "Pass --run <file> or the SDK file field.");
  }
  const effectiveOptions = input ?? options;
  const { identity, events } = await readWork(selector, effectiveOptions);
  const requestPath = await confine(requestFile, identity.cwd);
  const request = JSON.parse(await readFile(requestPath, "utf8")) as Record<string, unknown>;
  const requestKeys = new Set(["schema_version", "type", "work", "by", "run_id", "seq", "data"]);
  const unexpectedRequest = Object.keys(request).filter((key) => !requestKeys.has(key));
  if (request.schema_version !== 1 ||
      !["run.started", "run.steered", "run.ended"].includes(String(request.type)) ||
      request.work !== identity.packet.id ||
      request.by !== "runner" ||
      typeof request.run_id !== "string" ||
      !Number.isInteger(request.seq) ||
      (request.seq as number) < 0 ||
      unexpectedRequest.length > 0 ||
      !request.data || typeof request.data !== "object" || Array.isArray(request.data)) {
    throw issue("TN-SCHEMA", "The run request does not match the record-run schema.", "Correct the request and retry.");
  }
  const runType = request.type as keyof typeof runKeys;
  if (runType === "run.started" && request.seq !== 0 ||
      runType !== "run.started" && request.seq === 0) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${runType} has an invalid sequence.`,
      "Use seq 0 for run.started and a positive seq for later records.",
    );
  }
  const runIdValue = runMetadataRunId(String(request.type), "run_id", request.run_id);
  const data = request.data as Record<string, unknown>;
  if ("transcript" in data) {
    throw issue("TN-WORK-AUTHORITY", "Run events cannot store transcripts.", "Keep transcript pointers in runner metadata.");
  }
  const allowed = runKeys[runType];
  const unexpected = Object.keys(data).filter((key) => !allowed.has(key as never) &&
    !(runType === "run.started" && ["role", "complexity", "route"].includes(key)));
  if (unexpected.length > 0) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${request.type} contains unsupported data keys: ${unexpected.sort().join(", ")}.`,
      "Keep only the fixed run-record fields for this event type.",
    );
  }
  const missing = [...requiredRunKeys[runType]].filter((key) => !(key in data));
  if (missing.length > 0) {
    throw issue(
      "TN-WORK-AUTHORITY",
      `Run event ${request.type} is missing data keys: ${missing.sort().join(", ")}.`,
      "Record every fixed field for this event type.",
    );
  }
  const sanitized = sanitizeRunData(runType, data);
  const duplicateEvent = events.find((event) =>
    event.type === request.type && event.data?.run_id === runIdValue && event.data?.seq === request.seq);
  if (duplicateEvent) return duplicate(duplicateEvent.id, shared(identity));
  const previous = events.findLast((event) => event.data?.run_id === runIdValue && event.type === "run.started");
  const factory = await recordFactoryRun(identity.cwd, identity.packet, data, previous?.data);
  if (factory) {
    for (const field of ["role", "complexity"] as const) {
      const value = data[field];
      if (value === undefined) continue;
      if (!safeFactoryText(value)) throw issue("TN-WORK-AUTHORITY", `Run event ${runType} field ${field} is not a factory name.`,
        "Use a bounded factory identifier, not opaque text or a credential.");
      sanitized[field] = value;
    }
    if (data.route !== undefined) sanitized.route = factorySelectors(data.route);
    sanitized.factory = factory;
  }
  const event = await appendWorkEvent(identity, String(request.type), {
    run_id: runIdValue,
    seq: request.seq,
    ...sanitized,
  }, { ...effectiveOptions, actor: "runner" });
  return { result: shared(identity, [event.id]), findings: [] };
}

export async function withWorkLock<T>(
  identity: WorkIdentity,
  work: () => Promise<T>,
): Promise<T> {
  const directory = path.join(identity.cwd, ".tenet", "runs", identity.packet.id);
  await mkdir(directory, { recursive: true });
  const filename = path.join(directory, "lock");
  const handle = await open(filename, "wx").catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw issue("TN-WORK-ATTEMPT", "Another Tenet command holds the work lock.", "Wait, then retry.");
    }
    throw error;
  });
  try {
    await handle.close();
    return await work();
  } finally {
    await rm(filename, { force: true });
  }
}

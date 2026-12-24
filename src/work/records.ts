import { mkdir, readFile, readdir } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import { parseDocument, stringify } from "yaml";
import { confine, writeAtomic } from "../core/fs.js";
import { git } from "../core/git.js";
import { sha256, ulid } from "../core/hash.js";
import { message } from "../core/messages.js";
import { fail, type Finding } from "../core/output.js";
import { validate } from "../core/schema.js";
import { loadPolicy } from "../policy/index.js";
import type { Event, Packet } from "../types/generated.js";
import type { RecordsStore } from "../verify/records.js";
import type { PromiseContext } from "../verify/promise-records.js";
import { projectWork as projectViewWork, type WorkProjectionInput } from "../views/next.js";

export type WorkContext = {
  cwd?: string;
  now?: () => Date;
  actor?: string;
  stdin?: unknown;
  stdout?: unknown;
  promiseStore?: Pick<RecordsStore, "read" | "write">;
  promiseContext?: PromiseContext;
};

export type WorkIdentity = {
  cwd: string;
  directory: string;
  relative: string;
  packet: Packet;
  packetPath: string;
  records: string;
};

export type WorkProjection = WorkProjectionInput;

export type MutationResult = {
  work: WorkProjection | null;
  events: string[];
  next: { who: string; action: string; command: string | null } | null;
};

export function refuseQuickPullRequestMutation(
  identity: WorkIdentity,
  command: string,
  fix = "Perform this action on the pull request so its participants can see and answer it.",
): void {
  if (identity.packet.lane === "quick" && /^pr-[1-9]\d*$/.test(identity.packet.id)) {
    throw fail(
      "TN-USAGE-WORK",
      `${command} is not a local operation for quick pull-request work ${identity.packet.id}.`,
      fix,
    );
  }
}

const statusTargets = new Set([
  "active",
  "blocked",
  "waiting-owner",
  "parked",
  "cancelled",
  "superseded",
]);
const stations = new Set([
  "intake",
  "define",
  "triage",
  "shape",
  "commit",
  "design",
  "plan",
  "build",
  "verify",
  "review",
  "validate",
  "integrate",
  "release",
  "observe",
  "close",
]);
const canonicalStations = ["intake", "define", "build", "verify", "integrate", "close"];
const forgeOwnedEdges = new Set(["define>build", "build>verify", "verify>integrate"]);

function legalMoveTargets(stage: string, status: string | null): string[] {
  const choices = new Set<string>();
  const index = canonicalStations.indexOf(stage);
  if (index >= 0) {
    const next = canonicalStations[index + 1];
    if (next) choices.add(next);
    if (stage === "verify" || stage === "integrate") choices.add("build");
  } else {
    for (const station of stations) if (station !== stage) choices.add(station);
  }
  for (const target of statusTargets) if (target !== status) choices.add(target);
  return [...choices];
}

async function hasPullRequest(identity: WorkIdentity): Promise<boolean> {
  if (identity.packet.source?.startsWith("pr-")) return true;
  const events = await packetEvents(identity);
  if (events.some((event) =>
    typeof event.data?.pull_request === "number" ||
    typeof event.data?.pr === "number")) return true;
  const receipts = path.join(identity.cwd, ".tenet", "runner", "works", identity.packet.id + ".json");
  try {
    const receipt = JSON.parse(await readFile(receipts, "utf8")) as { pull_request?: unknown; pr?: unknown };
    return receipt.pull_request !== undefined || receipt.pr !== undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function utcSeconds(now: Date): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function utcMinute(now: Date): string {
  return now.toISOString().slice(0, 16) + "Z";
}

function policyFinding(error: unknown, fallback: string): Finding {
  if (error && typeof error === "object" && "code" in error &&
      "severity" in error && "message" in error && "fix" in error) return error as Finding;
  return fail("TN-USAGE-WORK", fallback, "Pass --work <alias>, or switch to a packet branch.");
}

export async function actorFor(cwd: string): Promise<string> {
  const configured = (await git(["config", "user.name"], { cwd }).catch(() => "")).trim();
  const policy = await loadPolicy({ cwd });
  const owner = (policy.owners ?? []).find((entry) =>
    configured === entry.name || configured.startsWith(entry.name + " "));
  return owner?.name ?? (configured || "agent");
}

export async function selectedWork(cwd: string, requested?: string): Promise<WorkIdentity> {
  const policy = await loadPolicy({ cwd });
  const records = policy.paths.records.replaceAll("\\", "/").replace(/\/+$/, "");
  const quickPullRequest = /^pr-[1-9]\d*$/.exec(requested ?? "");
  if (quickPullRequest?.[0]) {
    const alias = quickPullRequest[0];
    const directory = path.join(cwd, ".tenet", "runs", alias);
    return {
      cwd,
      directory,
      relative: path.relative(cwd, directory).replaceAll("\\", "/"),
      packet: {
        id: alias,
        title: `Pull request ${alias.slice("pr-".length)}`,
        type: "feature",
        lane: "quick",
        source: alias,
        stage: "build",
        status: "active",
        history: [],
      },
      packetPath: path.join(directory, "work.yaml"),
      records,
    };
  }
  const packets = path.join(cwd, ...records.split("/"), "packets");
  let selector = requested;
  if (selector === undefined) {
    const branch = (await git(["branch", "--show-current"], { cwd })).trim();
    const match = /^tenet\/((?:CP-(?:\d{4}|[0-9A-HJKMNP-TV-Z]{6,52})))(?:-|$)/.exec(branch);
    selector = match?.[1];
  }
  if (!selector) {
    const words = message("TN-USAGE-WORK", {
      command: "work",
      detail: "no work selected and the current branch is not a work branch",
    });
    throw wordsFinding("TN-USAGE-WORK", words);
  }
  let entries: Dirent[];
  try {
    entries = await readdir(packets, { withFileTypes: true });
  } catch (error) {
    throw policyFinding(error, `No packet records were found for ${selector}.`);
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const packetPath = path.join(packets, entry.name, "packet.yaml");
    let text: string;
    try {
      text = await readFile(packetPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const document = parseDocument(text, { merge: false, uniqueKeys: true });
    if (document.errors.length) continue;
    const raw = document.toJS({ maxAliasCount: 100 }) as Record<string, unknown>;
    const packetAlias = raw.id ?? raw.alias;
    const packetUlid = raw.ulid ?? raw["x-ulid"];
    if (packetAlias !== selector && packetUlid !== selector) continue;
    if (!validPacket(raw)) {
      throw {
        ...fail(
          "TN-SCHEMA",
          message("TN-SCHEMA", {
            path: path.relative(cwd, packetPath).replaceAll("\\", "/"),
            schema: "packet",
            pointer: "/",
          }).message,
          "Repair packet.yaml, then retry the work command.",
        ),
        file: path.relative(cwd, packetPath).replaceAll("\\", "/"),
      } satisfies Finding;
    }
    return {
      cwd,
      directory: path.dirname(packetPath),
      relative: path.relative(cwd, packetPath).replaceAll("\\", "/"),
      packet: raw as Packet,
      packetPath,
      records,
    };
  }
  const words = message("TN-USAGE-WORK", {
    command: "work",
    detail: `unknown work item ${selector}`,
  });
  throw wordsFinding("TN-USAGE-WORK", words);
}

function wordsFinding(code: string, words: { message: string; fix: string }): Finding {
  return { code, severity: "error", rule: null, file: null, line: null, ...words };
}

function validPacket(value: unknown): value is Packet {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const packet = value as Record<string, unknown>;
  return typeof packet.id === "string" &&
    typeof packet.title === "string" &&
    typeof packet.type === "string" &&
    (packet.type !== "factory" || (
      ["improvement", "mandatory-replacement", "containment", "restoration"].includes(String(packet.purpose)) &&
      (packet.purpose !== "improvement" || typeof packet.improvement === "string" && packet.improvement.trim().length > 0)
    )) &&
    typeof packet.stage === "string" &&
    typeof packet.status === "string" &&
    Array.isArray(packet.history);
}

export function projectWork(packet: Packet): WorkProjection {
  return projectViewWork(packet);
}

export async function packetEvents(identity: WorkIdentity): Promise<Event[]> {
  const directory = path.join(identity.directory, "events");
  let entries: Dirent[];
  try {
    entries = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const events: Event[] = [];
  for (const entry of entries) {
    const value = JSON.parse(await readFile(path.join(directory, entry.name), "utf8")) as unknown;
    if (validate("event", value).ok) events.push(value as Event);
  }
  return events.sort((left, right) => left.id.localeCompare(right.id));
}

export async function appendWorkEvent(
  identity: WorkIdentity,
  type: string,
  data: Record<string, unknown>,
  options: WorkContext,
): Promise<Event> {
  const now = options.now?.() ?? new Date();
  const existing = await packetEvents(identity);
  const referenced = new Set(existing.flatMap((event) => event.prev));
  const previous = existing.filter((event) => !referenced.has(event.id)).map((event) => event.id).sort();
  const event: Event = {
    id: ulid(now),
    prev: previous,
    type,
    work: identity.packet.id,
    time: utcSeconds(now),
    by: options.actor ?? await actorFor(identity.cwd),
    data,
  };
  const directory = path.join(identity.directory, "events");
  await mkdir(directory, { recursive: true });
  await writeAtomic(path.join(directory, event.id + ".json"), JSON.stringify(event, null, 2) + "\n");
  return event;
}

export async function workMove(
  selector: string | undefined,
  target: string,
  reason: string | undefined,
  options: WorkContext = {},
): Promise<{ result: MutationResult; findings: Finding[] }> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const identity = await selectedWork(cwd, selector);
  refuseQuickPullRequestMutation(identity, "move");
  const { packet } = identity;
  if (packet.stage === target || packet.status === target) {
    const duplicate = packet.history.findLast((entry) => entry.to === target);
    return {
      result: { work: projectWork(packet), events: [], next: nextFor(packet) },
      findings: [{
        ...fail(
          "TN-WORK-DUPLICATE",
          `Already recorded as ${duplicate?.at ?? target}; nothing new was written.`,
          "None needed.",
        ),
        severity: "warning",
      }],
    };
  }
  if (!stations.has(target) && !statusTargets.has(target)) {
    throw fail(
      "TN-WORK-EDGE",
      `${packet.stage} → ${target} is not a station or holding status for ${packet.id}.`,
      `Choose a legal target: ${legalMoveTargets(packet.stage, packet.status).join(", ")}.`,
    );
  }
  if (stations.has(target) && canonicalStations.includes(packet.stage)) {
    const fromIndex = canonicalStations.indexOf(packet.stage);
    const toIndex = canonicalStations.indexOf(target);
    const loopBack = packet.stage === "verify" && target === "build" ||
      packet.stage === "integrate" && target === "build";
    if (toIndex < 0 || toIndex !== fromIndex + 1 && !loopBack) {
      throw fail(
        "TN-WORK-EDGE",
        `${packet.stage} → ${target} is not a legal local move for ${packet.id}: the pack does not list this edge.`,
        packet.stage === "intake"
          ? `Run tenet move --work ${packet.id} --to define; shape is the first agent step there. Legal targets: ${legalMoveTargets(packet.stage, packet.status).join(", ")}.`
          : `Choose a legal target: ${legalMoveTargets(packet.stage, packet.status).join(", ")}.`,
      );
    }
    if (forgeOwnedEdges.has(`${packet.stage}>${target}`) && await hasPullRequest(identity)) {
      throw fail(
        "TN-WORK-EDGE",
        `${packet.stage} → ${target} is not a legal local move for ${packet.id}: the pull request owns this edge.`,
        `Let the pull request action move the work. Other local choices: ${legalMoveTargets(packet.stage, packet.status)
          .filter((choice) => choice !== target).join(", ")}.`,
      );
    }
  }

  const text = await readFile(identity.packetPath, "utf8");
  const document = parseDocument(text, { merge: false, uniqueKeys: true });
  if (document.errors.length) throw document.errors[0] ?? new Error("Invalid packet.yaml");
  const now = options.now?.() ?? new Date();
  const actor = options.actor ?? await actorFor(cwd);
  const history: NonNullable<Packet["history"]>[number] = {
    at: utcMinute(now),
    to: target as Packet["history"][number]["to"],
    by: actor,
    ...(reason ? { reason } : {}),
  };
  if (stations.has(target)) {
    history.from = packet.stage;
    document.setIn(["stage"], target);
  } else {
    document.setIn(["status"], target);
  }
  document.addIn(["history"], history);
  const event = await appendWorkEvent(
    identity,
    stations.has(target) ? "work.moved" : "work.status",
    stations.has(target) ? { station: target, ...(reason ? { reason } : {}) } : { status: target },
    { ...options, actor },
  );
  await writeAtomic(identity.packetPath, document.toString({ lineWidth: 0 }));
  const updated = document.toJS({ maxAliasCount: 100 }) as Packet;
  return { result: { work: projectWork(updated), events: [event.id], next: nextFor(updated) }, findings: [] };
}

function nextFor(packet: Packet): MutationResult["next"] {
  if (packet.status === "done" || packet.status === "cancelled" || packet.status === "superseded") return null;
  if (packet.status === "blocked" || packet.status === "waiting-owner") {
    return { who: "Owner", action: "decide", command: `tenet decide --work ${packet.id}` };
  }
  return { who: "agent", action: packet.stage, command: `tenet status --work ${packet.id}` };
}

export async function readWork(
  selector: string | undefined,
  options: WorkContext = {},
): Promise<{
  identity: WorkIdentity;
  projection: WorkProjection;
  events: Event[];
}> {
  const identity = await selectedWork(path.resolve(options.cwd ?? process.cwd()), selector);
  return { identity, projection: projectWork(identity.packet), events: await packetEvents(identity) };
}

export async function criteriaBinding(identity: WorkIdentity): Promise<{
  definition_digest: string;
  criteria_digest: string;
  criteria: {
    schema_version: 1;
    work: string;
    implements: string[];
    acceptance: Array<{ id: string; methods: string[] }>;
  };
}> {
  const definition = await readFile(path.join(identity.directory, "definition.md"));
  const definitionText = definition.toString("utf8");
  const criteriaPath = path.join(identity.directory, "criteria.json");
  const criteriaBytes = await readFile(criteriaPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw fail("TN-WORK-STALE", "The approved definition has no criteria.json.", "Generate criteria for the definition.");
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(criteriaBytes.toString("utf8")) as unknown;
  } catch {
    throw fail("TN-SCHEMA", "criteria.json is not valid JSON.", "Repair criteria.json before approval.");
  }
  if (!validate("criteria", parsed).ok) {
    throw fail("TN-SCHEMA", "criteria.json does not match the criteria schema.", "Repair criteria.json before approval.");
  }
  const criteria = parsed as {
    schema_version: 1;
    work: string;
    implements: string[];
    acceptance: Array<{ id: string; methods: string[] }>;
  };
  if (criteria.work !== identity.packet.id) {
    throw fail("TN-WORK-STALE", `Criteria belong to ${criteria.work}, not ${identity.packet.id}.`, "Regenerate criteria for this work.");
  }
  const requirements = new Set<string>();
  for (const match of definitionText.matchAll(/^Implements:\s*(.+)$/gm)) {
    for (const id of match[1]?.match(/[A-Z][A-Z0-9]*-\d+/g) ?? []) requirements.add(id);
  }
  if (requirements.size === 0) {
    for (const match of definitionText.matchAll(/\[([A-Z][A-Z0-9]*-\d+)\]/g)) {
      if (match[1] && !match[1].startsWith("AB-")) requirements.add(match[1]);
    }
  }
  const expected = [...requirements].sort();
  const actual = [...new Set(criteria.implements)].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw fail(
      "TN-WORK-STALE",
      `Criteria implements ${actual.join(", ") || "no requirements"}, but the definition names ${expected.join(", ") || "none"}.`,
      "Regenerate criteria from the current definition before approval.",
    );
  }
  const acceptance = new Set(definitionText.match(/\bAB-\d+\b/g) ?? []);
  const unmapped = criteria.acceptance
    .map((entry) => entry.id)
    .filter((id) => !acceptance.has(id));
  if (unmapped.length > 0) {
    throw fail(
      "TN-WORK-STALE",
      `Criteria names acceptance cases outside the definition: ${unmapped.join(", ")}.`,
      "Keep only acceptance case IDs named by the definition.",
    );
  }
  return {
    definition_digest: "sha256:" + sha256(definition),
    criteria_digest: "sha256:" + sha256(criteriaBytes),
    criteria,
  };
}

export async function confinedRecordsPath(cwd: string, value: string): Promise<string> {
  return confine(value, cwd);
}

export async function updatePacket(
  identity: WorkIdentity,
  update: (document: ReturnType<typeof parseDocument>, packet: Packet) => void,
): Promise<Packet> {
  const text = await readFile(identity.packetPath, "utf8");
  const document = parseDocument(text, { merge: false, uniqueKeys: true });
  if (document.errors.length) throw document.errors[0] ?? new Error("Invalid packet.yaml");
  update(document, identity.packet);
  await writeAtomic(identity.packetPath, document.toString({ lineWidth: 0 }));
  const updated = document.toJS({ maxAliasCount: 100 }) as unknown;
  if (!validPacket(updated)) throw new Error("Invalid updated packet");
  return updated;
}

export function packetYamls(value: Packet): string {
  return stringify(value, { lineWidth: 0 });
}

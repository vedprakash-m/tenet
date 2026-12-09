import { parseDocument } from "yaml";
import { pinCommit, git } from "../core/git.js";
import { validate } from "../core/schema.js";
import { readEvents } from "../kernel/events.js";
import { reduce } from "../kernel/reduce.js";
import { loadPolicy } from "../policy/index.js";
import type { Event, ProofCard } from "../types/generated.js";

export type WorkNextAction = {
  who: string | null;
  action: string;
  command: string | null;
  request?: { id: string; name: string; options: unknown[]; evaluation: string | null; expires: string | null };
  card?: { evaluation: string; tested_revision: string; run: string; attempt: number; conclusion: string; locator: string };
};

export type WorkProjection = {
  alias: string;
  id: string;
  station: string | null;
  status: string | null;
  lane: string | null;
  endpoint: string | null;
};

export const packetAlias = /^CP-(?:[0-9]{4}|[0-9A-HJKMNP-TV-Z]{6,52})$/;
export const quickAlias = /^pr-[1-9]\d*$/;
const nativeAlias = /^tenet\/(CP-(?:[0-9]{4}|[0-9A-HJKMNP-TV-Z]{6,52}))-[a-z0-9-]+$/;
const recordsRef = "refs/tenet/records";

function nonempty(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export async function gitRead(cwd: string, args: string[]): Promise<string | null> {
  try { return (await git(args, { cwd })).trim(); }
  catch (error) {
    if ((error as { code?: string | number }).code === "ENOENT") throw error;
    return null;
  }
}

export function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Depends on unapproved #151 D3.
export async function workSelector(cwd: string, explicit?: string): Promise<string | null> {
  if (explicit !== undefined) return explicit;
  const branch = await gitRead(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return branch?.match(nativeAlias)?.[1] ?? null;
}

export async function pinnedWork(cwd: string, selector: string, asOf: string) {
  const [head, records] = await Promise.all([pinCommit("HEAD", { cwd }), gitRead(cwd, ["rev-parse", "--verify", recordsRef + "^{commit}"])]);
  const policy = await loadPolicy({ cwd, ref: head });
  const listed = await git(["ls-tree", "-r", "--name-only", "-z", head, "--", policy.paths.records + "/packets"], { cwd });
  const root = policy.paths.records + "/packets/";
  const nativePaths = listed.split("\0").filter((file) =>
    file.startsWith(root) && /^[^/]+\/packet\.yaml$/.test(file.slice(root.length)));
  let directory: string | null = null;
  let alias: string | null = null;
  if (quickAlias.test(selector)) {
    alias = selector;
  } else {
    const candidates = packetAlias.test(selector)
      ? nativePaths.filter((file) => {
        const folder = file.slice(root.length).split("/")[0];
        return folder === selector || folder?.startsWith(selector + "-");
      }) : nativePaths;
    for (const file of candidates) {
      const bytes = await git(["show", head + ":" + file], { cwd });
      // A native work file uses YAML. The identity itself is also recorded by work.created.
      const document = parseDocument(bytes);
      if (document.errors.length) continue;
      const identity = objectValue(document.toJS({ maxAliasCount: 20 }));
      const item = nonempty(identity.alias ?? identity.id);
      if (item && packetAlias.test(item) && (item === selector || identity.ulid === selector)) {
        if (directory) throw new Error("Multiple packets match " + selector);
        alias = item;
        directory = file.slice(0, -"/packet.yaml".length);
      }
    }
  }
  if (!alias) return null;
  const input = { cwd, records_dir: policy.paths.records };
  const project = directory ? await readEvents(head, alias, input) : { events: [], findings: [] };
  const forge = records ? await readEvents(records, alias, { ...input, store: "records" }) : { events: [], findings: [] };
  const events = [...project.events, ...forge.events];
  const replay = reduce(events, {}, asOf, { work: alias });
  // A quick PR can have local run observations before the recorder creates its stream.
  const reduced = quickAlias.test(alias) && events.length === 0
    ? { ...replay, findings: replay.findings.filter(({ code }) => code !== "TN-EV-NO-CREATE") } : replay;
  const state = objectValue(reduced.state);
  const work = {
    alias, id: nonempty(state.ulid) ?? alias,
    station: reduced.justified_station,
    status: nonempty(state.status),
    lane: nonempty(state.lane),
    endpoint: nonempty(state.endpoint),
  } satisfies WorkProjection;
  return { work, head, records, directory, policy, events, reduced, findings: [...project.findings, ...forge.findings] };
}

export function openWorkRequests(events: readonly Event[], asOf: string) {
  const answered = new Set(events.filter(({ type }) => type === "decision.made")
    .map(({ data }) => nonempty(data?.request ?? data?.request_id ?? objectValue(data?.decision).target)));
  return events.filter(({ type }) => type === "decision.requested").flatMap(({ id, data }) => {
    const request = objectValue(data?.request ?? data);
    const requestId = nonempty(request.id) ?? id;
    const name = nonempty(request.name);
    const expires = nonempty(request.expires ?? request.expires_at);
    if (!name || answered.has(requestId) || expires && Date.parse(expires) <= Date.parse(asOf)) return [];
    return [{ id: requestId, name, options: Array.isArray(request.options) ? request.options : [],
      evaluation: nonempty(request.evaluation ?? request.evaluation_id), expires }];
  });
}

async function workCard(cwd: string, revision: string, alias: string, tested: string) {
  const latest = await gitRead(cwd, ["show", revision + ":proof/" + alias + "/latest"]);
  if (!latest) return null;
  const locator = objectValue(JSON.parse(latest));
  const evaluation = nonempty(locator.evaluation_id);
  const run = nonempty(locator.id);
  const attempt = Number(locator.attempt);
  if (!evaluation || !/^[A-Za-z0-9-]+$/.test(evaluation) || !run || !/^[A-Za-z0-9-]+$/.test(run) ||
      !Number.isSafeInteger(attempt) || attempt < 1) return null;
  const path = "proof/" + alias + "/" + evaluation + "/" + run + "-" + attempt + ".json";
  const bytes = await gitRead(cwd, ["show", revision + ":" + path]);
  if (!bytes) return null;
  const data: unknown = JSON.parse(bytes);
  if (!validate("proof-card", data).ok) return null;
  const proof = data as ProofCard;
  const wire = objectValue(proof);
  const testedRevision = nonempty(objectValue(wire.tested).commit ?? wire.tested_revision);
  const conclusion = nonempty(wire.conclusion);
  if (testedRevision !== tested || !conclusion) return null;
  return { evaluation, tested_revision: tested, run, attempt, conclusion, locator: revision + ":" + path };
}

export function nextAction(events: readonly Event[], work: WorkProjection, asOf: string, card?: WorkNextAction["card"]): WorkNextAction[] {
  if (work.endpoint) return [];
  const requests = openWorkRequests(events, asOf);
  if (requests.length) return requests.map((request) => ({ who: "owner", action: "request-decision", command: null, request }));
  if (work.station === "verify" && !card) return [{ who: "ci", action: "wait-for-evidence", command: null }];
  const gate = events.filter(({ type, data }) => type === "gate" && data?.station === work.station)
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).at(-1);
  const next = objectValue(gate?.data?.next);
  return [{ who: nonempty(next.who) ?? "ci", action: nonempty(next.action) ?? "wait-for-evidence",
    command: nonempty(next.command), ...(card ? { card } : {}) }];
}

// Depends on unapproved #151 D13. CLI and MCP read one pinned project and records revision.
export async function projectWorkNext(cwd: string, selector: string, asOf: string) {
  const snapshot = await pinnedWork(cwd, selector, asOf);
  if (!snapshot) return null;
  const card = snapshot.records
    ? await workCard(cwd, snapshot.records, snapshot.work.alias, snapshot.head) : null;
  return { records_revision: snapshot.records, work: snapshot.work,
    next_actions: nextAction(snapshot.events, snapshot.work, asOf, card ?? undefined) };
}

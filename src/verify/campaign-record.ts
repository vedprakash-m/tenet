import { parseDocument } from "yaml";
import { git, gitEnvironment } from "../core/git.js";
import { campaignHaltedState } from "../core/campaign.js";
import { fail } from "../core/output.js";
import { validate } from "../core/schema.js";
import { loadPolicy } from "../policy/index.js";
import { match } from "../policy/selectors.js";
import type { Decision } from "../types/generated.js";
import { policyDigestAt } from "./policy-digest.js";
import { campaignDigest, inheritedApproval, type CampaignDecision, type Inheritance } from "./campaign-approval.js";
import { decisionRecordFilter, sameLogin } from "./decisions.js";
import type { RecordsStore } from "./records.js";

export type CampaignConfig = {
  id: string;
  targets: string[];
  excluded: Array<{ target: string; reason: string }>;
  scope: string[];
  stop?: { failed: number };
  digest: string;
  folder?: string;
};

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0);

export function campaignConfig(id: string, contents: string): CampaignConfig {
  function invalid(): never {
    throw fail("TN-SCHEMA", `Campaign ${id} has invalid campaign.yaml.`, "Repair targets, excluded, scope and stop.failed, then retry.");
  }
  if (Buffer.byteLength(contents, "utf8") > 65_536) invalid();
  let raw: unknown;
  try {
    const document = parseDocument(contents, { merge: false, uniqueKeys: true });
    if (document.errors.length) invalid();
    raw = document.toJS({ maxAliasCount: 100 });
  } catch { invalid(); }
  const data = object(raw);
  if (!data || !strings(data.targets) || !strings(data.scope)) invalid();
  const targets = data.targets as string[];
  const scope = data.scope as string[];
  const excluded: CampaignConfig["excluded"] = [];
  if (data.excluded !== undefined) {
    if (!Array.isArray(data.excluded)) invalid();
    for (const value of data.excluded) {
      const item = object(value);
      if (!item || typeof item.target !== "string" || !item.target || typeof item.reason !== "string" || !item.reason) invalid();
      excluded.push({ target: item.target, reason: item.reason });
    }
  }
  let stop: CampaignConfig["stop"];
  if (data.stop !== undefined) {
    const value = object(data.stop);
    if (!value || typeof value.failed !== "number" || !Number.isSafeInteger(value.failed) || value.failed < 1) invalid();
    stop = { failed: value.failed };
  }
  if (excluded.some(({ target }) => !targets.includes(target)) ||
      new Set(excluded.map(({ target }) => target)).size !== excluded.length) invalid();
  return { id, targets: [...new Set(targets)].sort(), excluded, scope: [...new Set(scope)].sort(),
    ...(stop ? { stop } : {}), digest: campaignDigest(targets, scope) };
}

const packetId = /^(?:CP-(?:\d{4}|[0-9A-HJKMNP-TV-Z]{6,52}))$/;
const prefix = (records: string): string => {
  const root = records.replaceAll("\\", "/").replace(/\/+$/, "");
  return root === "." ? "packets/" : `${root}/packets/`;
};

function packet(contents: string): Record<string, unknown> | undefined {
  try {
    const document = parseDocument(contents, { merge: false, uniqueKeys: true });
    return document.errors.length ? undefined : object(document.toJS({ maxAliasCount: 100 }));
  } catch { return undefined; }
}

async function tree(cwd: string, ref: string, records: string): Promise<string[]> {
  const names = await git(["ls-tree", "-r", "--name-only", "-z", ref, "--", prefix(records)],
    { cwd, env: gitEnvironment() });
  return names.split("\0").filter(Boolean);
}

async function show(cwd: string, ref: string, filename: string): Promise<string | undefined> {
  return git(["show", `${ref}:${filename}`], { cwd, env: gitEnvironment() }).catch(() => undefined);
}

async function campaignLocation(cwd: string, ref: string, records: string, id: string):
  Promise<{ folder: string; contents?: string } | undefined> {
  if (!packetId.test(id)) return undefined;
  const names = await tree(cwd, ref, records);
  const packets = names.filter((name) => name.endsWith("/packet.yaml"));
  const preferred = packets.filter((name) => name.slice(prefix(records).length).split("/")[0] === id ||
    name.slice(prefix(records).length).split("/")[0]?.startsWith(`${id}-`));
  for (const name of [...preferred, ...packets.filter((item) => !preferred.includes(item))]) {
    const contents = await show(cwd, ref, name);
    if (!contents || packet(contents)?.id !== id) continue;
    const folder = name.slice(0, -"/packet.yaml".length);
    const config = await show(cwd, ref, folder + "/campaign.yaml");
    return { folder, ...(config !== undefined ? { contents: config } : {}) };
  }
  return undefined;
}

export async function campaignAt(cwd: string, ref: string, records: string, id: string):
  Promise<CampaignConfig | undefined> {
  const location = await campaignLocation(cwd, ref, records, id);
  if (!location || location.contents === undefined) return undefined;
  return { ...campaignConfig(id, location.contents), folder: location.folder };
}

export async function campaignChildAt(cwd: string, base: string, head: string, records: string):
  Promise<{ work: string; parent: string; target?: string; paths: string[]; configChanged: boolean } | undefined> {
  const names = (await git(["--literal-pathspecs", "diff", "--name-only", "--no-renames", "-z", `${base}...${head}`, "--"],
    { cwd, env: gitEnvironment() })).split("\0").filter(Boolean);
  const found = [];
  for (const name of names.filter((item) => item.startsWith(prefix(records)) && item.endsWith("/packet.yaml"))) {
    const contents = await show(cwd, head, name);
    const data = contents === undefined ? undefined : packet(contents);
    if (!data || typeof data.id !== "string" || typeof data["x-parent-campaign"] !== "string") continue;
    found.push({ work: data.id, parent: data["x-parent-campaign"],
      ...(typeof data.campaign_target === "string" ? { target: data.campaign_target } : {}) });
  }
  if (found.length !== 1) return undefined;
  const child = found[0];
  if (!child) return undefined;
  const paths = names.filter((name) => !name.startsWith(prefix(records)));
  const location = names.some((name) => name.startsWith(prefix(records)) && name.endsWith("/campaign.yaml"))
    ? await campaignLocation(cwd, base, records, child.parent) : undefined;
  const configChanged = !!location && names.includes(`${location.folder}/campaign.yaml`);
  return { ...child, paths, configChanged };
}

type StoredDecision = { key: string; decision: Decision };

function decisions(files: Record<string, string>, repository: string, campaign: CampaignConfig): StoredDecision[] {
  const active = decisionRecordFilter(Object.entries(files), repository);
  const entries = new Map<string, StoredDecision>();
  const requests = new Map<string, Record<string, unknown>>();
  const observations = new Map<string, Record<string, unknown>>();
  for (const [name, raw] of Object.entries(files)) {
    try {
      const data = object(JSON.parse(raw));
      if (!data) continue;
      if (name.startsWith("decisions/requests/") && typeof data.request_id === "string") requests.set(data.request_id, data);
      if (name.startsWith("observations/") && data.kind === "decision-observation") {
        const key = /(?:^|\/)([a-f0-9]{64})\.json$/.exec(name)?.[1];
        const observation = object(data.data);
        if (key && observation) observations.set(key, observation);
      }
    } catch { continue; }
  }
  for (const [name, raw] of Object.entries(files)) {
    let value: unknown;
    try { value = JSON.parse(raw); } catch { continue; }
    const data = object(value);
    if (!data) continue;
    const key = /(?:^|\/)([a-f0-9]{64})\.json$/.exec(name)?.[1];
    if (!key) continue;
    const observation = observations.get(key);
    const scoped = (decision: Record<string, unknown>): boolean => {
      const request = typeof decision.request_id === "string" ? requests.get(decision.request_id) : undefined;
      const requestScope = request ? request.repository === repository && request.decision_name === "campaign-approval" &&
        request.target === campaign.id && object(request.subject)?.digest === campaign.digest : undefined;
      const observationScope = observation ? observation.repository === repository : undefined;
      if (requestScope === false || observationScope === false) return false;
      return requestScope === true || observationScope === true;
    };
    if (name.startsWith("decisions/")) {
      if (data.name !== "campaign-approval" || !validate("decision", data).ok || !active(name, data) || !scoped(data)) continue;
      entries.set(key, { key, decision: data as Decision });
    } else if (name.startsWith("observations/") && data.kind === "decision-observation") {
      const current = object(data.data);
      if (!current || current.repository !== repository || !active(name, current)) continue;
      const decision = object(current.candidate) ?? object(current.decision);
      if (!decision || decision.name !== "campaign-approval" || !validate("decision", decision).ok || !scoped(decision)) continue;
      entries.set(key, { key, decision: decision as Decision });
    }
  }
  return [...entries.values()];
}

async function campaignDecisions(records: RecordsStore, repository: string, campaign: CampaignConfig,
  policyDigest: string | undefined, pr?: number): Promise<CampaignDecision[]> {
  const [filed, observed, current] = await Promise.all([
    records.readFiledDecisions?.().catch(() => undefined),
    records.readObservations?.().catch(() => undefined),
    pr && records.readDecisions ? records.readDecisions(pr).catch(() => undefined) : undefined,
  ]);
  const files = { ...observed?.files, ...current?.files, ...filed?.files };
  const eligible = decisions(files, repository, campaign).filter(({ decision }) =>
    decision.target === campaign.id && decision.subject.kind === "campaign" &&
    decision.subject.digest === campaign.digest &&
    // It stands on the content of tenet.yaml, not on the commit it was asked at.
    policyDigest !== undefined && Reflect.get(decision, "x-policy-digest") === policyDigest &&
    // A campaign approval is never delegable, so one that says it was delegated approves nothing.
    !(decision.kind === "approve" && Reflect.get(decision, "x-delegation") !== undefined));
  const view = ({ key, decision }: StoredDecision): CampaignDecision => ({ id: decision.id ?? key, kind: decision.kind,
    name: "campaign-approval", campaign: campaign.id, campaign_digest: campaign.digest, actor: decision.actor,
    strength: decision.proof.strength, policy_revision: policyDigest ?? "",
    ...(decision.expiry ? { expiry: decision.expiry } : {}) });
  const competing = eligible.find(({ decision }) => decision.kind !== "approve");
  if (competing) return [view(competing)];
  // Children open side by side can each be approved; those answers agree. The longest-lasting comes first.
  const until = ({ decision }: StoredDecision) => decision.expiry ? Date.parse(decision.expiry) || 0 : Number.MAX_SAFE_INTEGER;
  return [...eligible].sort((a, b) => until(b) - until(a) || a.key.localeCompare(b.key)).map(view);
}

/** The approval, or the veto, that stands for this campaign now. */
export async function campaignDecision(records: RecordsStore, repository: string, campaign: CampaignConfig,
  policyDigest: string | undefined, pr?: number): Promise<CampaignDecision | undefined> {
  return (await campaignDecisions(records, repository, campaign, policyDigest, pr))[0];
}

export async function campaignHaltedAt(cwd: string, ref: string, records: string, campaign: CampaignConfig): Promise<boolean> {
  if (!campaign.stop) return false;
  const names = (await tree(cwd, ref, records)).filter((name) => name.endsWith("/packet.yaml"));
  const children = [];
  for (const name of names) {
    const contents = await show(cwd, ref, name);
    const data = contents === undefined ? undefined : packet(contents);
    if (!data || data["x-parent-campaign"] !== campaign.id) continue;
    const target = typeof data.campaign_target === "string" ? data.campaign_target :
      campaign.targets.length === 1 ? campaign.targets[0] : undefined;
    if (!target) continue;
    children.push({ target, verified: data.endpoint === "checked" || data.endpoint === "integrated",
      failed: data.status === "cancelled" || data.endpoint === "blocked" });
  }
  return campaignHaltedState(campaign.targets, campaign.excluded, children, campaign.stop);
}

export async function campaignTargetLevel(cwd: string, ref: string): Promise<string | undefined> {
  const contents = await show(cwd, ref, "tenet.yaml");
  const requested = contents === undefined ? undefined : packet(contents)?.level;
  if (typeof requested === "string") return requested;
  return loadPolicy({ cwd, ref }).then((policy) => policy.level, () => undefined);
}

export async function campaignRecord(input: {
  cwd: string; base: string; head: string; records: string; repository: string; store: RecordsStore; pr?: number;
  author?: string; committers?: string[] | undefined; loadCommitters?: () => Promise<string[] | undefined>;
  owners?: readonly { id: string; forge_accounts?: readonly string[] }[]; level?: string;
  protected: string[]; at: string;
}): Promise<{ child: string; campaign?: CampaignConfig; target?: string; paths: string[]; configChanged: boolean; halted?: boolean;
  inheritance: Inheritance; unavailable?: string } | undefined> {
  const child = await campaignChildAt(input.cwd, input.base, input.head, input.records).catch(() => undefined);
  if (!child) return undefined;
  let campaign: CampaignConfig | undefined;
  try { campaign = await campaignAt(input.cwd, input.base, input.records, child.parent); }
  catch (error) {
    return { child: child.work, paths: child.paths, configChanged: child.configChanged,
      inheritance: { inherited: false, reason: "no-decision" }, unavailable: error instanceof Error ? error.message : "campaign.yaml is unreadable" };
  }
  if (!campaign) return { child: child.work, paths: child.paths, configChanged: child.configChanged,
    inheritance: { inherited: false, reason: "no-decision" } };
  const halted = await campaignHaltedAt(input.cwd, input.base, input.records, campaign).catch(() => undefined);
  if (halted !== false) return { child: child.work, campaign, paths: child.paths, configChanged: child.configChanged,
    halted: halted === true, inheritance: { inherited: false, reason: halted ? "halted" : "no-decision" },
    ...(halted === undefined ? { unavailable: "campaign children could not be read" } : {}) };
  const policyDigest = await policyDigestAt(input.cwd, input.base);
  const found = await campaignDecisions(input.store, input.repository, campaign, policyDigest, input.pr);
  const target = child.target ?? (campaign.targets.length === 1 ? campaign.targets[0] : undefined);
  const owners = input.owners ?? await loadPolicy({ cwd: input.cwd, ref: input.base }).then((policy) => policy.owners ?? [], () => []);
  const level = input.level ?? await campaignTargetLevel(input.cwd, input.base);
  const committers = input.committers ?? (found[0]?.kind === "approve" && input.loadCommitters ? await input.loadCommitters().catch(() => undefined) : undefined);
  const judge = (decision: CampaignDecision | undefined) => {
    const owner = decision ? owners.find((item) => sameLogin(item.id, decision.actor) ||
      item.forge_accounts?.some((account) => sameLogin(account, decision.actor))) : undefined;
    return inheritedApproval({
      campaign: { id: campaign.id, targets: campaign.targets, excluded: campaign.excluded, scope: campaign.scope, digest: campaign.digest },
      decision: decision ? { ...decision, actor_accounts: owner?.forge_accounts ?? [] } : undefined,
      child: { work: child.work, parent_campaign: child.parent, target: target ?? "",
        paths: child.paths, author: input.author ?? "", committers,
        protected: child.configChanged || input.protected.some((file) => child.paths.includes(file)) },
      policy_revision: policyDigest ?? "unreadable", at: input.at, ...(level ? { level } : {}),
    });
  };
  // One approver may have written this child; another's approval still covers it.
  const inheritance = found.map(judge).find((result) => result.inherited) ?? judge(found[0]);
  return { child: child.work, campaign, ...(target ? { target } : {}), paths: child.paths,
    configChanged: child.configChanged, halted: false, inheritance };
}

export function campaignRequestEligible(value: NonNullable<Awaited<ReturnType<typeof campaignRecord>>>, protectedPaths: string[]): boolean {
  const campaign = value.campaign;
  return !!campaign && !value.halted && !!value.target && campaign.targets.includes(value.target) && !campaign.excluded.some(({ target }) => target === value.target) &&
    !value.configChanged &&
    !!value.paths.length && !!campaign.scope.length && value.paths.every((path) => match(campaign.scope, path)) &&
    !protectedPaths.some((path) => value.paths.includes(path));
}

export async function campaignRequestPending(store: RecordsStore, pr: number, repository: string, campaign: CampaignConfig,
  evaluation: string): Promise<boolean> {
  if (!store.readDecisions) return false;
  const stored = await store.readDecisions(pr).catch(() => undefined);
  if (!stored) return false;
  const requests = new Set<string>();
  const shown = new Set<string>();
  for (const [name, raw] of Object.entries(stored.files)) {
    try {
      const value = object(JSON.parse(raw));
      if (!value) continue;
      if (name.startsWith("decisions/requests/") && value.decision_name === "campaign-approval" &&
          value.repository === repository && value.work === `pr-${pr}` && value.target === campaign.id &&
          value.evaluation_id === evaluation && object(value.subject)?.digest === campaign.digest &&
          typeof value.request_id === "string") requests.add(value.request_id);
      if (name.startsWith("decisions/presentations/") && typeof value.request_id === "string") shown.add(value.request_id);
    } catch { continue; }
  }
  return [...requests].some((id) => shown.has(id));
}

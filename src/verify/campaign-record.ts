import { parseDocument } from "yaml";
import { git, gitEnvironment } from "../core/git.js";
import { fail } from "../core/output.js";
import { validate } from "../core/schema.js";
import { match } from "../policy/selectors.js";
import type { Decision } from "../types/generated.js";
import { campaignDigest, inheritedApproval, type CampaignDecision, type Inheritance } from "./campaign-approval.js";
import { decisionRecordFilter } from "./decisions.js";
import type { RecordsStore } from "./records.js";

export type CampaignConfig = {
  id: string;
  targets: string[];
  excluded: Array<{ target: string; reason: string }>;
  scope: string[];
  stop?: { failed: number };
  digest: string;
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

export async function campaignAt(cwd: string, ref: string, records: string, id: string):
  Promise<CampaignConfig | undefined> {
  if (!packetId.test(id)) return undefined;
  const names = await tree(cwd, ref, records);
  const packets = names.filter((name) => name.endsWith("/packet.yaml"));
  const preferred = packets.filter((name) => name.slice(prefix(records).length).split("/")[0] === id ||
    name.slice(prefix(records).length).split("/")[0]?.startsWith(`${id}-`));
  for (const name of [...preferred, ...packets.filter((item) => !preferred.includes(item))]) {
    const contents = await show(cwd, ref, name);
    if (!contents || packet(contents)?.id !== id) continue;
    const config = await show(cwd, ref, name.slice(0, -"/packet.yaml".length) + "/campaign.yaml");
    return config === undefined ? undefined : campaignConfig(id, config);
  }
  return undefined;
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
      ...(typeof data["x-campaign-target"] === "string" ? { target: data["x-campaign-target"] } : {}) });
  }
  if (found.length !== 1) return undefined;
  const child = found[0];
  if (!child) return undefined;
  const paths = names.filter((name) => !name.startsWith(prefix(records)) && !name.startsWith(".tenet/"));
  const configChanged = names.some((name) => {
    if (!name.startsWith(prefix(records)) || !name.endsWith("/campaign.yaml")) return false;
    const folder = name.slice(prefix(records).length).split("/")[0] ?? "";
    return folder === child.parent || folder.startsWith(`${child.parent}-`);
  });
  return { ...child, paths, configChanged };
}

type StoredDecision = { key: string; decision: Decision };

function decisions(files: Record<string, string>, repository: string): StoredDecision[] {
  const active = decisionRecordFilter(Object.entries(files), repository);
  const entries = new Map<string, StoredDecision>();
  for (const [name, raw] of Object.entries(files)) {
    let value: unknown;
    try { value = JSON.parse(raw); } catch { continue; }
    const data = object(value);
    if (!data) continue;
    const key = /(?:^|\/)([a-f0-9]{64})\.json$/.exec(name)?.[1];
    if (!key) continue;
    if (name.startsWith("decisions/")) {
      if (data.name !== "campaign-approval" || !validate("decision", data).ok || !active(name, data)) continue;
      entries.set(key, { key, decision: data as Decision });
    } else if (name.startsWith("observations/") && data.kind === "decision-observation") {
      const observation = object(data.data);
      if (!observation || observation.repository !== repository || !active(name, observation)) continue;
      const decision = object(observation.decision);
      if (!decision || decision.name !== "campaign-approval" || !validate("decision", decision).ok) continue;
      entries.set(key, { key, decision: decision as Decision });
    }
  }
  return [...entries.values()];
}

export async function campaignDecision(records: RecordsStore, repository: string, campaign: CampaignConfig,
  policyRevision: string, pr?: number): Promise<CampaignDecision | undefined> {
  const [filed, observed, current] = await Promise.all([
    records.readFiledDecisions?.().catch(() => undefined),
    records.readObservations?.().catch(() => undefined),
    pr && records.readDecisions ? records.readDecisions(pr).catch(() => undefined) : undefined,
  ]);
  const files = { ...observed?.files, ...current?.files, ...filed?.files };
  const eligible = decisions(files, repository).filter(({ decision }) =>
    decision.kind === "approve" && decision.target === campaign.id && decision.subject.kind === "campaign" &&
    decision.subject.digest === campaign.digest && decision.proof.policy_revision === policyRevision);
  if (eligible.length !== 1) return undefined;
  const entry = eligible[0];
  if (!entry) return undefined;
  const { decision } = entry;
  return { id: decision.id ?? entry.key, kind: decision.kind, name: decision.name ?? "",
    campaign: campaign.id, campaign_digest: campaign.digest, actor: decision.actor,
    strength: decision.proof.strength, policy_revision: decision.proof.policy_revision,
    ...(decision.expiry ? { expiry: decision.expiry } : {}) };
}

export async function campaignRecord(input: {
  cwd: string; base: string; head: string; records: string; repository: string; store: RecordsStore; pr?: number;
  author?: string; committers?: string[] | undefined; protected: string[]; at: string; policyRevision: string;
}): Promise<{ child: string; campaign?: CampaignConfig; target?: string; paths: string[]; configChanged: boolean;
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
  const decision = await campaignDecision(input.store, input.repository, campaign, input.policyRevision, input.pr);
  const target = child.target ?? (campaign.targets.length === 1 ? campaign.targets[0] : undefined);
  const inheritance = inheritedApproval({
    campaign: { id: campaign.id, targets: campaign.targets, scope: campaign.scope, digest: campaign.digest },
    decision, child: { work: child.work, parent_campaign: child.parent, target: target ?? "",
      paths: child.paths, author: input.author ?? "", committers: input.committers,
      protected: child.configChanged || input.protected.some((file) => child.paths.includes(file)) },
    policy_revision: input.policyRevision, at: input.at,
  });
  return { child: child.work, campaign, ...(target ? { target } : {}), paths: child.paths,
    configChanged: child.configChanged, inheritance };
}

export function campaignRequestEligible(value: NonNullable<Awaited<ReturnType<typeof campaignRecord>>>, protectedPaths: string[]): boolean {
  const campaign = value.campaign;
  return !!campaign && !!value.target && campaign.targets.includes(value.target) && !value.configChanged &&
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

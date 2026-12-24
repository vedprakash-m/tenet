/**
 * The first reviewed integration anchor (kernel §1, CP-0063): selected in protected policy, and usable only with the
 * approved `change-policy` decision of the pull request that the block names. It reads Git, the kept decisions and one
 * pull request; it writes nothing.
 */
import { catFileBatch, git } from "../core/git.js";
import { jcs } from "../core/hash.js";
import { makeRequest } from "./decisions.js";
import type { Policy } from "../policy/index.js";
import { decisionRevision, sameLogin } from "./decisions.js";
import type { ForgeAdapter } from "./forge.js";
import { readHealthFloor, recordedHealthDecisions } from "./health-record.js";
import type { GateDecisionHandoff } from "./record.js";
import type { RecordsStore } from "./records.js";

type Input = {
  cwd: string;
  /** The default-branch commit whose policy is read. */
  head: string;
  repository: string;
  default_branch: string;
  policy: (ref: string) => Promise<Policy>;
  forge: Pick<ForgeAdapter, "getPullRequest">;
  records: Pick<RecordsStore, "read" | "readDecisions" | "readFiledDecisions">;
  now?: Date;
};
export type AnchorResult = { anchor?: { commit: string; seq: number }; reason?: string; known?: string[] };

export const anchorTarget = "health.integration_anchor";

/** What is still open when a start is adopted, and so must stay in sight: kernel §1. */
export async function openAtAdoption(records: Pick<RecordsStore, "read" | "readFiledDecisions">, cwd: string,
  anchor: string, now: Date): Promise<string[]> {
  const items: string[] = [];
  for (const raw of Object.values((await records.readFiledDecisions?.())?.files ?? {})) {
    try {
      const decision = JSON.parse(raw);
      if (decision.name === "accept-health-regression" && decision.kind === "waive" && Date.parse(decision.expiry) > now.getTime()) {
        items.push(`${String(decision.target)} waived until ${String(decision.expiry)}`);
      }
    } catch { continue; }
  }
  const commits = (await git(["rev-list", "--first-parent", anchor], { cwd })).split("\n").filter(Boolean);
  const index = await records.read(commits.map((commit) => `health/integrations/${commit}.json`));
  for (const [name, raw] of Object.entries(index.files)) {
    const commit = /health\/integrations\/([0-9a-f]+)\.json$/.exec(name)?.[1];
    if (!commit) continue;
    try {
      const entry = JSON.parse(raw);
      if (entry.conflicts?.length) items.push(`conflicting integration receipts for ${commit}`);
      else if (!entry.receipt_digest) items.push(`no integration receipt for ${commit}`);
    } catch { items.push(`unreadable integration entry for ${commit}`); }
  }
  return [...new Set(items)].sort();
}

const invalid = (why: string): AnchorResult => ({ reason: `the reviewed anchor ${why}` });

async function hasCommit(commit: string, cwd: string): Promise<boolean> {
  const present = () => git(["cat-file", "-e", `${commit}^{commit}`], { cwd }).then(() => true, () => false);
  if (await present()) return true;
  await git(["fetch", "--no-tags", "--filter=blob:none", "origin", commit], { cwd }).catch(() => undefined);
  return present();
}

/** Every kept answer, also one that lost to an earlier one: a later stop must be seen. */
function answers(files: Record<string, string>, repository: string, pr: number) {
  const latest = Object.fromEntries(Object.entries(files).map(([name, raw]) => {
    try {
      const entry = JSON.parse(raw);
      if (entry.data?.candidate) return [name, JSON.stringify({ ...entry, data: { ...entry.data, decision: entry.data.candidate } })];
    } catch { /* left as it is */ }
    return [name, raw];
  }));
  return recordedHealthDecisions(latest, repository, pr);
}

type RequestInput = {
  cwd: string;
  pr: { number: number; head: string; author: string };
  repository: string;
  /** The policy before this pull request: it says who may approve. */
  policy: Policy;
  load: (ref: string) => Promise<Policy>;
  base: string;
  evaluation: string;
  records: Pick<RecordsStore, "read" | "readDecisions" | "readFiledDecisions">;
  now: Date;
  publish: (markdown: string) => Promise<{ visible_source_id: string; presented_at: string }>;
};

/** The one `change-policy` request for a pull request that adds or changes the block, or why there is none. */
export async function anchorRequest(input: RequestInput): Promise<{ handoff?: GateDecisionHandoff; note?: string }> {
  const { cwd, pr, policy } = input;
  const text = (await catFileBatch(pr.head, ["tenet.yaml"], { cwd, allowMissing: true })).get("tenet.yaml");
  if (!text?.includes("integration_anchor")) return {};
  const block = (await input.load(pr.head)).health?.integration_anchor;
  if (!block || jcs(block) === jcs(policy.health?.integration_anchor ?? null)) return {};
  if (block.approval_pr !== pr.number) {
    return { note: `reviewed anchor: the block names pull request #${block.approval_pr} for its approval, not this one` };
  }
  if (policy.level === "assure") {
    return { note: "reviewed anchor: at assure this needs a person-present approval, which a comment cannot give" };
  }
  const bots = policy.bots?.flatMap((bot) => bot.forge_accounts ?? []) ?? [];
  const owners = (policy.owners ?? []).map(({ id, forge_accounts }) => ({ id,
    forge_accounts: (forge_accounts ?? []).filter((account) => !bots.some((bot) => sameLogin(bot, account))) }))
    .filter(({ forge_accounts }) => forge_accounts.length);
  if (!owners.length) return { note: "reviewed anchor: no owner has a forge account to approve it" };

  const revision = decisionRevision(input.base);
  const subject = decisionRevision(pr.head);
  const known = await openAtAdoption(input.records, cwd, block.commit, input.now).catch(() => null);
  const plain = (value: string) => value.replace(/[\r\n`<>@]+/g, " ");
  const request = {
    repository: input.repository, work: `pr-${pr.number}`, target: anchorTarget,
    subject: { kind: "commit" as const, digest: subject, base: revision },
    decision_kind: "approve" as const, decision_name: "change-policy" as const,
    question: `Approve the reviewed integration start: repository ${plain(block.repository)}, branch ` +
      `${plain(block.default_branch)}, commit ${block.commit}, sequence ${block.sequence}, health floor ` +
      `${block.health_floor}, approval_pr #${block.approval_pr}. Still open at adoption: ` +
      (known === null ? "could not be read" : known.length ? plain(known.join("; ")) : "nothing recorded") + ".",
    choices: [{ id: "1", label: "stop" }], evaluation_id: input.evaluation, policy_revision: revision,
    allowed_actors: owners.map(({ id }) => id),
  };
  // A redelivery posts nothing new: this request has already been shown.
  const id = makeRequest(request).request_id;
  const kept = await input.records.readDecisions?.(pr.number);
  const shown = Object.entries(kept?.files ?? {}).some(([name, raw]) =>
    name.startsWith("decisions/presentations/") && raw.includes(id));
  if (shown) return {};
  return { handoff: {
    gate: { next: { action: "request-decision" } }, commit: pr.head, publish: input.publish, request,
    proof: { owners, level: policy.level, pr_author: pr.author, minimum_strength: "forge-verified" },
  } };
}

export async function readIntegrationAnchor(input: Input): Promise<AnchorResult> {
  const { cwd } = input;
  // A policy that never mentions the key is not loaded again: such a project reports what it always did.
  const text = (await catFileBatch(input.head, ["tenet.yaml"], { cwd, allowMissing: true })).get("tenet.yaml");
  if (!text?.includes("integration_anchor")) return { reason: "no reviewed anchor" };
  const block = (await input.policy(input.head)).health?.integration_anchor;
  if (!block) return { reason: "no reviewed anchor" };
  if (block.repository !== input.repository || block.default_branch !== input.default_branch) {
    return invalid("names another repository or branch");
  }
  // The standard record job checks out one commit; the history is needed to place the anchor.
  if ((await git(["rev-parse", "--is-shallow-repository"], { cwd })).trim() === "true") {
    await git(["fetch", "--no-tags", "--filter=blob:none", "--unshallow", "origin", input.head], { cwd });
  }
  const mainline = new Set((await git(["rev-list", "--first-parent", input.head], { cwd })).split("\n"));
  if (!mainline.has(block.commit)) return invalid("is not on the default branch's first-parent history");
  const floor = await readHealthFloor(block.commit, cwd);
  if (!floor || `sha256:${floor.sha256.replace(/^sha256:/, "")}` !== block.health_floor) {
    return invalid("does not match the health floor at its commit");
  }

  const pr = await input.forge.getPullRequest(block.approval_pr);
  if (!pr.mergedAt || !pr.mergeCommit || !mainline.has(pr.mergeCommit) || !mainline.has(pr.base)) {
    return invalid("names a pull request that is not merged into the default branch");
  }
  // Who may approve comes from the policy before that pull request, never from what it changed.
  const before = await input.policy(pr.base);
  const bots = before.bots?.flatMap((bot) => bot.forge_accounts ?? []) ?? [];
  const owners = before.owners?.flatMap((owner) => owner.forge_accounts ?? []) ?? [];
  const allowed = (account: string, strength: string) =>
    owners.some((owner) => sameLogin(owner, account)) && !bots.some((bot) => sameLogin(bot, account)) &&
    (before.level !== "verify" && before.level !== "assure" || !!pr.author && !sameLogin(pr.author, account)) &&
    (strength === "person-present" || before.level !== "assure" && strength === "forge-verified");

  const kept = await input.records.readDecisions?.(block.approval_pr);
  let approved = false;
  for (const { decision, account } of answers(kept?.files ?? {}, input.repository, block.approval_pr)) {
    if (decision.name !== "change-policy" || !account || !allowed(account, decision.proof.strength)) continue;
    const subject = decision.subject.digest?.split(":")[1];
    if (!subject || decisionRevision(subject) !== decision.subject.digest || !await hasCommit(subject, cwd)) continue;
    const held = (await input.policy(subject).catch(() => undefined))?.health?.integration_anchor;
    if (!held || jcs(held) !== jcs(block)) continue;
    // Any other answer from someone who may approve holds it back.
    if (decision.kind !== "approve") return invalid("is not approved: its change-policy decision was refused or withdrawn");
    approved = true;
  }
  return approved ? { anchor: { commit: block.commit, seq: block.sequence },
    known: await openAtAdoption(input.records, cwd, block.commit, input.now ?? new Date()) }
    : invalid(`is not approved: pull request #${block.approval_pr} has no approved change-policy decision for this block`);
}

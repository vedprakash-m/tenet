/**
 * The first reviewed integration anchor (kernel §1, CP-0063): selected in protected policy, and usable only with the
 * approved `change-policy` decision of the pull request that the block names. It reads Git, the kept decisions and one
 * pull request; it writes nothing.
 */
import { catFileBatch, git } from "../core/git.js";
import { jcs, sha256 } from "../core/hash.js";
import type { ReceiptKey } from "../core/sign.js";
import { openIntegrations } from "./health-integration.js";
import type { Policy } from "../policy/index.js";
import { requestedLevel } from "../policy/load.js";
import { decisionRecordFilter, decisionRevision, sameLogin } from "./decisions.js";
import type { ForgeAdapter } from "./forge.js";
import { readHealthFloor, recordedHealthDecisions } from "./health-record.js";
import type { GateDecisionHandoff } from "./record.js";
import type { RecordsStore } from "./records.js";
import { countsWithoutSignature } from "./person-present.js";

type Input = {
  cwd: string;
  /** The default-branch commit whose policy is read. */
  head: string;
  repository: string;
  default_branch: string;
  policy: (ref: string) => Promise<Policy>;
  forge: Pick<ForgeAdapter, "getPullRequest">;
  records: Pick<RecordsStore, "read" | "readDecisions" | "readFiledDecisions" | "readObservations">;
  now?: Date;
  evidence?: Pick<RecordsStore, "read"> | undefined;
  verifyKey?: ReceiptKey | undefined;
};
export type AnchorResult = { anchor?: { commit: string; seq: number }; reason?: string; known?: string[] };

export const anchorTarget = "health.integration_anchor";

type Receipts = {
  evidence: Pick<RecordsStore, "read"> | undefined; verifyKey: ReceiptKey | undefined;
  repository: string; default_branch: string;
};

/** What is still open when a start is adopted, and so must stay in sight: kernel §1. */
export async function openAtAdoption(records: Pick<RecordsStore, "read" | "readFiledDecisions" | "readObservations">, cwd: string,
  anchor: string, now: Date, receipts: Receipts): Promise<string[]> {
  const items: string[] = [];
  const filed = Object.entries((await records.readFiledDecisions?.())?.files ?? {});
  // A filed answer lasts only while the review that gave it stands.
  const active = decisionRecordFilter(filed.length ? Object.entries((await records.readObservations?.())?.files ?? {}) : [],
    receipts.repository);
  for (const [name, raw] of filed) {
    if (!active(name)) continue;
    try {
      const decision = JSON.parse(raw);
      if (decision.name === "accept-health-regression" && decision.kind === "waive" && Date.parse(decision.expiry) > now.getTime()) {
        items.push(`${String(decision.target)} waived until ${String(decision.expiry)}`);
      }
    } catch { continue; }
  }
  const commits = (await git(["rev-list", "--first-parent", "--parents", anchor], { cwd })).split("\n").filter(Boolean)
    .map((line) => { const [commit, first_parent] = line.split(" "); return { commit: commit!, first_parent: first_parent ?? "" }; });
  items.push(...await openIntegrations({ commits, records, ...receipts }));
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
function answers(files: Record<string, string>, repository: string, pr: number, level: string | undefined) {
  const latest = Object.fromEntries(Object.entries(files).map(([name, raw]) => {
    try {
      const entry = JSON.parse(raw);
      if (entry.data?.candidate) return [name, JSON.stringify({ ...entry, data: { ...entry.data, decision: entry.data.candidate } })];
    } catch { /* left as it is */ }
    return [name, raw];
  }));
  return recordedHealthDecisions(latest, repository, pr, undefined, level);
}

type RequestInput = {
  cwd: string;
  pr: { number: number; head: string; author: string };
  repository: string;
  /** The policy before this pull request: it says who may approve. */
  policy: Policy;
  load: (ref: string) => Promise<Policy>;
  base: string;
  records: Pick<RecordsStore, "read" | "readDecisions" | "readFiledDecisions" | "readObservations">;
  now: Date;
  evidence?: Pick<RecordsStore, "read"> | undefined;
  verifyKey?: ReceiptKey | undefined;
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
  const owners = (policy.owners ?? []).map(({ id, forge_accounts, keys }) => ({ id,
    forge_accounts: (forge_accounts ?? []).filter((account) => !bots.some((bot) => sameLogin(bot, account))), ...(keys ? { keys } : {}) }))
    .filter(({ forge_accounts }) => forge_accounts.length);
  if (!owners.length) return { note: "reviewed anchor: no owner has a forge account to approve it" };

  // A branch name reaches the comment, so it must be one Git accepts and short enough to show.
  const named = block.default_branch.length <= 255 && await git(["check-ref-format", `refs/heads/${block.default_branch}`],
    { cwd }).then(() => !block.default_branch.startsWith("-"), () => false);
  if (!named) return { note: "reviewed anchor: default_branch is not a usable branch name, so no approval was asked" };
  if (block.repository !== input.repository) {
    return { note: "reviewed anchor: the block names another repository, so no approval was asked" };
  }
  // One request for one pull request, block and head: nothing else about the evaluation may ask again.
  const asked = sha256(jcs({ pr: pr.number, head: pr.head, block })).replace(/^sha256:/, "").slice(0, 16);
  const kept = await input.records.readDecisions?.(pr.number);
  const shown = Object.entries(kept?.files ?? {}).some(([name, raw]) =>
    name.startsWith("decisions/presentations/") && raw.includes(`"${asked}"`));
  if (shown) return {};
  const revision = decisionRevision(input.base);
  const subject = decisionRevision(pr.head);
  const known = await openAtAdoption(input.records, cwd, block.commit, input.now, {
    evidence: input.evidence, verifyKey: input.verifyKey,
    repository: block.repository, default_branch: block.default_branch }).catch(() => null);
  // Shown as literal text, and bounded.
  const literal = (value: string) => "`" + value.replace(/[\r\n`]+/g, " ").slice(0, 255) + "`";
  const listed = known === null ? "could not be read" : !known.length ? "nothing recorded"
    : known.slice(0, 20).map(literal).join(", ") + (known.length > 20 ? ` and ${known.length - 20} more` : "");
  const request = {
    repository: input.repository, work: `pr-${pr.number}`, target: anchorTarget,
    subject: { kind: "commit" as const, digest: subject, base: revision },
    decision_kind: "approve" as const, decision_name: "change-policy" as const,
    question: `Approve the reviewed integration start: repository ${literal(block.repository)}, branch ` +
      `${literal(block.default_branch)}, commit ${literal(block.commit)}, sequence ${block.sequence}, health floor ` +
      `${literal(block.health_floor)}, approval_pr #${block.approval_pr}. Still open at adoption: ${listed}.`,
    choices: [{ id: "1", label: "stop" }], evaluation_id: asked, policy_revision: revision,
    allowed_actors: owners.map(({ id }) => id),
  };
  return { handoff: {
    gate: { next: { action: "request-decision" } }, commit: pr.head, publish: input.publish, request,
    proof: { owners, level: policy.level, pr_author: pr.author, minimum_strength: "forge-verified", bots },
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
    countsWithoutSignature(strength, before.level);

  // The question was asked against the default branch as it stood between the branch point and the merge.
  const askedAgainst = async () => {
    const landed = (await git(["rev-parse", `${pr.mergeCommit}^1`], { cwd })).trim();
    const fork = (await git(["merge-base", pr.head, landed], { cwd })).trim();
    const since = (await git(["rev-list", "--first-parent", `${fork}..${landed}`], { cwd })).split("\n");
    return new Set([fork, ...since].filter((commit) => commit !== "" && mainline.has(commit)).map((commit) => decisionRevision(commit)));
  };

  const kept = await input.records.readDecisions?.(block.approval_pr);
  let approved = false;
  for (const { decision, account } of answers(kept?.files ?? {}, input.repository, block.approval_pr,
    requestedLevel(before))) {
    // A decision about anything else neither approves nor stops the start.
    if (decision.name !== "change-policy" || decision.target !== anchorTarget || !account ||
        !allowed(account, decision.proof.strength)) continue;
    const subject = decision.subject.digest?.split(":")[1];
    // Only an answer about the head that was merged counts.
    if (!subject || decisionRevision(subject) !== decision.subject.digest || subject !== pr.head ||
        !await hasCommit(subject, cwd)) continue;
    const held = (await input.policy(subject).catch(() => undefined))?.health?.integration_anchor;
    if (!held || jcs(held) !== jcs(block)) continue;
    // Any other answer from someone who may approve holds it back.
    if (decision.kind !== "approve") return invalid("is not approved: its change-policy decision was refused or withdrawn");
    const revision = decision.proof.policy_revision;
    if (revision !== decision.subject.base || !(await askedAgainst()).has(revision)) continue;
    approved = true;
  }
  return approved ? { anchor: { commit: block.commit, seq: block.sequence },
    known: await openAtAdoption(input.records, cwd, block.commit, input.now ?? new Date(), {
      evidence: input.evidence, verifyKey: input.verifyKey, repository: input.repository, default_branch: input.default_branch }) }
    : invalid(`is not approved: pull request #${block.approval_pr} has no approved change-policy decision for this block`);
}

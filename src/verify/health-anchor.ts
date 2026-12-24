/**
 * The first reviewed integration anchor (kernel §1, CP-0063): selected in protected policy, and usable only with the
 * approved `change-policy` decision of the pull request that the block names. It reads Git, the kept decisions and one
 * pull request; it writes nothing.
 */
import { catFileBatch, git } from "../core/git.js";
import { jcs } from "../core/hash.js";
import type { Policy } from "../policy/index.js";
import { decisionRevision, sameLogin } from "./decisions.js";
import type { ForgeAdapter } from "./forge.js";
import { readHealthFloor, recordedHealthDecisions } from "./health-record.js";
import type { RecordsStore } from "./records.js";

type Input = {
  cwd: string;
  /** The default-branch commit whose policy is read. */
  head: string;
  repository: string;
  default_branch: string;
  policy: (ref: string) => Promise<Policy>;
  forge: Pick<ForgeAdapter, "getPullRequest">;
  records: Pick<RecordsStore, "readDecisions">;
};
export type AnchorResult = { anchor?: { commit: string; seq: number }; reason?: string };

const invalid = (why: string): AnchorResult => ({ reason: `the reviewed anchor ${why}` });

async function hasCommit(commit: string, cwd: string): Promise<boolean> {
  const present = () => git(["cat-file", "-e", `${commit}^{commit}`], { cwd }).then(() => true, () => false);
  if (await present()) return true;
  await git(["fetch", "--no-tags", "--filter=blob:none", "origin", commit], { cwd }).catch(() => undefined);
  return present();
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
  for (const { decision, account } of recordedHealthDecisions(kept?.files ?? {}, input.repository, block.approval_pr)) {
    if (decision.name !== "change-policy" || !account || !allowed(account, decision.proof.strength)) continue;
    const subject = decision.subject.digest?.split(":")[1];
    if (!subject || decisionRevision(subject) !== decision.subject.digest || !await hasCommit(subject, cwd)) continue;
    const held = (await input.policy(subject).catch(() => undefined))?.health?.integration_anchor;
    if (!held || jcs(held) !== jcs(block)) continue;
    // Any other answer from someone who may approve holds it back.
    if (decision.kind !== "approve") return invalid("is not approved: its change-policy decision was refused or withdrawn");
    approved = true;
  }
  return approved ? { anchor: { commit: block.commit, seq: block.sequence } }
    : invalid(`is not approved: pull request #${block.approval_pr} has no approved change-policy decision for this block`);
}

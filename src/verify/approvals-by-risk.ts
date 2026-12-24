/**
 * Approvals by risk (R-145, CP-0034): when a project lists `approvals`, then from level `verify` a change needs its
 * lane's number of human decisions before it can merge, and the approval of its definition counts as one. Without the
 * key nothing is asked. Whatever cannot be read counts as not given.
 */
import { parseDocument } from "yaml";
import { git } from "../core/git.js";
import { sha256 } from "../core/hash.js";
import { requiredApprovals, type ApprovalLane, type Policy } from "../policy/index.js";
import { APPROVE_DEFINITION } from "./approval.js";
import { decisionRecordFilter } from "./decisions.js";
import { storedDelegationAllows } from "./delegation-replies.js";
import type { ForgeAdapter, PullRequestReview } from "./forge.js";
import { attributedStrength, storedDecisionValid } from "./person-present.js";
import type { RecordsStore } from "./records.js";

const order: readonly ApprovalLane[] = ["express", "quick", "careful", "deep"];

type Changed = { lanes: ApprovalLane[]; packets: Array<{ id: string; definition: string; criteria: string }> };

/** `unknown` is a lane that is written but cannot be understood. */
function packetOf(text: string): { id: string; lane: ApprovalLane | "unknown" | undefined } {
  try {
    const document = parseDocument(text, { uniqueKeys: true });
    const value = document.errors.length ? undefined : document.toJS({ maxAliasCount: 100 }) as { id?: unknown; lane?: unknown };
    if (!value) return { id: "", lane: "unknown" };
    const lane = value.lane === "standard" ? "careful" : value.lane;
    return { id: typeof value.id === "string" ? value.id : "", lane: lane === undefined || lane === null ? undefined :
      order.includes(lane as ApprovalLane) ? lane as ApprovalLane : "unknown" };
  } catch { return { id: "", lane: "unknown" }; }
}

/** The changed packets' lanes, before and after: a change cannot lower its own. */
async function changedPackets(cwd: string, base: string, head: string, records: string): Promise<Changed> {
  const root = records.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const prefix = root === "." || !root ? "packets/" : `${root}/packets/`;
  const fork = (await git(["merge-base", base, head], { cwd })).trim();
  const paths = (await git(["--literal-pathspecs", "diff", "--name-only", "--no-renames", "-z", fork, head, "--", prefix], { cwd }))
    .split("\0").filter(Boolean);
  const folders = [...new Set(paths.map((name) => name.slice(prefix.length).split("/")).filter((parts) => parts.length > 1)
    .map(([folder]) => prefix + folder))];
  const result: Changed = { lanes: [], packets: [] };
  const show = async (revision: string, name: string) =>
    (await git(["cat-file", "-e", `${revision}:${name}`], { cwd }).then(() => true, () => false))
      ? git(["show", `${revision}:${name}`], { cwd }) : undefined;
  for (const folder of folders) {
    const after = await show(head, `${folder}/packet.yaml`);
    const texts = [await show(fork, `${folder}/packet.yaml`), await show(base, `${folder}/packet.yaml`), after];
    for (const text of texts) {
      if (text === undefined) continue;
      const { lane } = packetOf(text);
      if (lane) result.lanes.push(lane === "unknown" ? "deep" : lane);
    }
    const [definition, criteria] = await Promise.all([show(head, `${folder}/definition.md`), show(head, `${folder}/criteria.json`)]);
    if (after !== undefined && definition !== undefined && criteria !== undefined) {
      result.packets.push({ id: packetOf(after).id, definition: `sha256:${sha256(Buffer.from(definition))}`,
        criteria: `sha256:${sha256(Buffer.from(criteria))}` });
    }
  }
  return result;
}

/** One person per owner; owners who share an account are one person. Bots and accounts no owner lists are nobody. */
function people(policy: Policy) {
  const bots = new Set((policy.bots ?? []).flatMap((bot) => bot.forge_accounts ?? []).map((name) => name.toLowerCase()));
  const names = new Map<string, string>();
  const accounts = new Map<string, string>();
  for (const owner of policy.owners ?? []) {
    const own = (owner.forge_accounts ?? []).map((name) => name.toLowerCase()).filter((name) => !bots.has(name));
    if (!own.length) continue;
    const same = new Set(own.map((name) => accounts.get(name)).filter((name): name is string => !!name));
    const person = [...same][0] ?? owner.id;
    names.set(owner.id, person);
    for (const [id, existing] of names) if (same.has(existing)) names.set(id, person);
    for (const [account, existing] of accounts) if (same.has(existing)) accounts.set(account, person);
    for (const account of own) accounts.set(account, person);
  }
  return {
    ofAccount: (account: string) => accounts.get(account.toLowerCase()),
    ofOwner: (id: string) => names.get(id),
    all: () => [...new Set(names.values())].sort(),
  };
}

/** The reviewers whose latest verdict approves exactly this commit. */
function approvingAccounts(reviews: PullRequestReview[], head: string,
  active: (review: PullRequestReview) => boolean): string[] {
  const latest = new Map<string, PullRequestReview>();
  for (const review of [...reviews].sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt))) {
    // A comment changes no verdict.
    if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state.toUpperCase())) {
      latest.set(review.actor.toLowerCase(), review);
    }
  }
  return [...latest.values()].filter((review) => review.state.toUpperCase() === "APPROVED" && review.commit === head &&
    active(review)).map((review) => review.actor);
}

type Stored = { data?: { repository?: unknown; decision?: Record<string, unknown> | null; candidate?: Record<string, unknown>;
  observation?: { created_at?: unknown } } };

/** The rules every other reader of a stored answer applies: its proof holds, and a delegate had the right then. */
function allowed(files: Record<string, string>, repository: string, level: Policy["level"],
  answer: Record<string, unknown>, at: number): boolean {
  const entries = Object.entries(files);
  const proof = answer.proof as { strength?: unknown } | undefined;
  if (!attributedStrength(proof?.strength, level) || !storedDecisionValid(entries, answer, { repository, level })) return false;
  let request: { work?: unknown; policy_revision?: unknown; allowed_actors?: unknown };
  try { request = JSON.parse(files[`decisions/requests/${String(answer.request_id)}.json`] ?? "") as typeof request; }
  catch { return false; }
  const holders = Array.isArray(request.allowed_actors) ? request.allowed_actors.filter((id): id is string => typeof id === "string") : [];
  return holders.includes(String(answer.actor)) || storedDelegationAllows(entries, repository, APPROVE_DEFINITION,
    String(request.work), String(request.policy_revision), holders, answer, at);
}

/** Owners whose approval of a changed packet's definition, as it now reads, still stands. */
function definers(files: Record<string, string>, repository: string, level: Policy["level"], pr: number,
  packets: Changed["packets"], active: (name: string, value: unknown) => boolean): string[] {
  const answers = Object.entries(files).flatMap(([name, raw]) => {
    if (!name.startsWith(`observations/pr-${pr}/`)) return [];
    try {
      const data = (JSON.parse(raw) as Stored).data;
      const decision = data?.candidate ?? data?.decision;
      return data?.repository === repository && decision?.name === APPROVE_DEFINITION && active(name, data) &&
        allowed(files, repository, level, decision, Date.parse(String(data.observation?.created_at))) ? [decision] : [];
    } catch { return []; }
  });
  return packets.flatMap(({ id, definition, criteria }) => {
    const about = answers.filter((answer) => answer.target === id && answer["x-criteria-digest"] === criteria &&
      (answer.subject as { digest?: unknown } | undefined)?.digest === definition);
    // Answers that disagree approve nothing.
    return about.every((answer) => answer.kind === "approve") ? about.map((answer) => String(answer.actor)) : [];
  });
}

const counted = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Why the change may not merge yet, in plain words, or nothing when it has what its lane needs. */
export async function approvalsOwed(input: {
  policy: Policy; level: Policy["level"]; cwd: string; repository: string; base: string; head: string;
  pr: { number: number; author?: string; mergedAt?: string };
  records: Pick<RecordsStore, "readDecisions">; forge: Pick<ForgeAdapter, "pullRequestReviews">;
}): Promise<string | undefined> {
  const { policy, pr, repository } = input;
  if (!policy.approvals || (input.level !== "verify" && input.level !== "assure") || pr.mergedAt) return undefined;
  const changed = await changedPackets(input.cwd, input.base, input.head, policy.paths?.records ?? "tenet")
    .catch(() => undefined);
  // A change with no packet is quick work (R-186). One that cannot be read may be anything.
  const lanes: ApprovalLane[] = !changed ? ["deep"] : changed.lanes.length ? changed.lanes : ["quick"];
  const needs = (lane: ApprovalLane) => requiredApprovals(policy, lane).humans;
  const lane = lanes.reduce((most, next) => needs(next) > needs(most) ||
    needs(next) === needs(most) && order.indexOf(next) > order.indexOf(most) ? next : most);
  const need = needs(lane);
  if (!need) return undefined;
  const person = people(policy);
  const author = pr.author ? person.ofAccount(pr.author) : undefined;
  const given = new Set<string>();
  const unread: string[] = [];
  const add = (who: string | undefined) => { if (who && who !== author) given.add(who); };
  const stored = await input.records.readDecisions?.(pr.number).catch(() => undefined);
  if (!pr.author) unread.push("The author is unknown, so no approval counts.");
  else if (!stored) unread.push("The records could not be read, so no approval counts.");
  else {
    const active = decisionRecordFilter(Object.entries(stored.files), repository);
    for (const id of definers(stored.files, repository, input.level, pr.number, changed?.packets ?? [], active)) add(person.ofOwner(id));
    const reviews = await input.forge.pullRequestReviews?.(pr.number).catch(() => undefined);
    if (!reviews) unread.push("The pull request's reviews could not be read, so none of them counts.");
    else {
      for (const account of approvingAccounts(reviews, input.head, (review) => active("", { source_kind: "pull_request_review",
        repository, observation: { forge_source_id: review.id, created_at: review.submittedAt,
          content_digest: review.contentDigest, state: review.state } }))) add(person.ofAccount(account));
    }
  }
  if (given.size >= need) return undefined;
  const missing = need - given.size;
  const others = person.all().filter((who) => who !== author && !given.has(who));
  return [
    `approvals: this change is in the ${lane} lane, which needs ${counted(need, "human decision")}. It has ${given.size}` +
      `${given.size ? ` (${[...given].sort().join(", ")})` : ""}.`,
    others.length >= missing
      ? `Still needed: ${counted(missing, "approval")} of the latest commit from: ${others.join(", ")}.`
      : `Still needed: ${counted(missing, "approval")}, and tenet.yaml lists too few other people who could give ` +
        `${missing === 1 ? "it" : "them"}: add to \`owners\`.`,
    "The author and bots do not count.",
    ...unread,
  ].join(" ");
}

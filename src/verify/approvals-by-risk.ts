/**
 * Approvals by risk (R-145, CP-0034): when a project lists `approvals`, then from level `verify` a change needs its
 * lane's number of human decisions before it can merge, and the approval of its definition counts as one. Without the
 * key nothing is asked. Whatever cannot be read counts as not given.
 */
import { parseDocument } from "yaml";
import { git } from "../core/git.js";
import { sha256 } from "../core/hash.js";
import { reviewSourceRevoked } from "../kernel/review-validity.js";
import { requiredApprovals, type ApprovalLane, type Policy } from "../policy/index.js";
import { decisionRecordFilter } from "./decisions.js";
import { policyDigestAt } from "./policy-digest.js";
import { authorshipFacts, definitionRecords, overallVerdict, type Authorship, type Stored } from "./definition-answers.js";
import type { ForgeAdapter, PullRequestReview } from "./forge.js";
import type { RecordsStore } from "./records.js";

const order: readonly ApprovalLane[] = ["express", "quick", "careful", "deep"];

/** One changed packet: its strongest lane, and what an approval of its definition must be about. */
type Packet = { lane: ApprovalLane; id?: string; definition?: string; criteria?: string };

/** `unknown` is a lane that is written but cannot be understood. */
function packetOf(text: string): { id: string; lane: ApprovalLane | "unknown" | undefined } {
  try {
    const document = parseDocument(text, { uniqueKeys: true });
    const value = document.errors.length ? undefined : document.toJS({ maxAliasCount: 100 }) as { id?: unknown; lane?: unknown };
    if (!value || typeof value !== "object" || Array.isArray(value)) return { id: "", lane: "unknown" };
    const lane = value.lane === "standard" ? "careful" : value.lane;
    return { id: typeof value.id === "string" ? value.id : "", lane: lane === undefined || lane === null ? undefined :
      order.includes(lane as ApprovalLane) ? lane as ApprovalLane : "unknown" };
  } catch { return { id: "", lane: "unknown" }; }
}

const stronger = (most: ApprovalLane, next: ApprovalLane) => order.indexOf(next) > order.indexOf(most) ? next : most;

/** The changed packets, each with its strongest lane before and after: a change cannot lower its own. */
async function changedPackets(cwd: string, base: string, head: string, records: string): Promise<Packet[]> {
  const root = records.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const prefix = root === "." || !root ? "packets/" : `${root}/packets/`;
  const fork = (await git(["merge-base", base, head], { cwd })).trim();
  const paths = (await git(["--literal-pathspecs", "diff", "--name-only", "--no-renames", "-z", fork, head, "--", prefix], { cwd }))
    .split("\0").filter(Boolean);
  const folders = [...new Set(paths.map((name) => name.slice(prefix.length).split("/")).filter((parts) => parts.length > 1)
    .map(([folder]) => prefix + folder))];
  const show = async (revision: string, name: string) =>
    (await git(["cat-file", "-e", `${revision}:${name}`], { cwd }).then(() => true, () => false))
      ? git(["show", `${revision}:${name}`], { cwd }) : undefined;
  return Promise.all(folders.map(async (folder) => {
    const after = await show(head, `${folder}/packet.yaml`);
    const texts = [await show(fork, `${folder}/packet.yaml`), await show(base, `${folder}/packet.yaml`), after];
    const lanes = texts.flatMap((text): ApprovalLane[] => {
      const lane = text === undefined ? undefined : packetOf(text).lane;
      return lane ? [lane === "unknown" ? "deep" : lane] : [];
    });
    // A packet that names no lane is quick work (R-186).
    const lane = lanes.length ? lanes.reduce(stronger) : "quick";
    const [definition, criteria] = await Promise.all([show(head, `${folder}/definition.md`), show(head, `${folder}/criteria.json`)]);
    if (after === undefined || definition === undefined || criteria === undefined) return { lane };
    return { lane, id: packetOf(after).id, definition: `sha256:${sha256(Buffer.from(definition))}`,
      criteria: `sha256:${sha256(Buffer.from(criteria))}` };
  }));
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

/**
 * The reviewers who approve exactly this commit and have not objected since. The order is the one every reader of a
 * stored review uses (`reviewSourceRevoked`); a time that cannot be read counts against the approval.
 */
function approvingAccounts(reviews: PullRequestReview[], head: string,
  active: (review: PullRequestReview) => boolean): string[] {
  // A comment changes no verdict.
  const verdicts = reviews.filter((review) => ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state.toUpperCase()));
  const observations = verdicts.map((review) => ({ forge_source_id: review.actor.toLowerCase(), created_at: review.submittedAt,
    content_digest: review.contentDigest, state: review.state }));
  const readable = (review: PullRequestReview) => Number.isFinite(Date.parse(review.submittedAt));
  const unclear = new Set(verdicts.filter((review) => !readable(review)).map((review) => review.actor.toLowerCase()));
  return verdicts.filter((review) => review.state.toUpperCase() === "APPROVED" && review.commit === head &&
    !unclear.has(review.actor.toLowerCase()) && !reviewSourceRevoked(observations, review.actor.toLowerCase()) &&
    active(review)).map((review) => review.actor);
}

/**
 * The people whose approval of this packet's definition, as it now reads, is recorded and still stands. The check of
 * each answer is the one the local reader uses; here each answer must also have been kept by the recorder, belong to
 * a request whose approval was filed, and name the policy revision it was asked under.
 */
function definers(files: Array<[string, Stored]>, repository: string, level: Policy["level"],
  packet: Packet, authorship: Authorship, policyDigest: string | undefined): Array<{ actor: string; giver?: string }> {
  const { id: target, definition, criteria } = packet;
  if (target === undefined || definition === undefined || criteria === undefined) return [];
  const { requests, answers } = definitionRecords({ files, repository: repository.toLowerCase(), target, definition,
    criteria, level, authorship, policyDigest });
  // Answers that disagree approve nothing.
  if (overallVerdict(answers) !== "approve" || answers.some(({ verdict }) => verdict !== "approve")) return [];
  const filed = new Set(answers.filter(({ file }) => file !== null).map(({ value }) => value.request_id));
  return answers.filter(({ kept, value }) => kept && filed.has(value.request_id) &&
    (value.proof as { policy_revision?: unknown } | undefined)?.policy_revision === requests.get(value.request_id)?.policy_revision)
    .map(({ value, giver }) => ({ actor: String(value.actor), ...(giver ? { giver } : {}) }));
}

/** The pull request's own records, and every filed decision with its observation: an approval may be older. */
async function storedRecords(records: Pick<RecordsStore, "readDecisions" | "readObservations" | "readFiledDecisions">,
  pr: number): Promise<Record<string, string> | undefined> {
  const reads = await Promise.all([records.readDecisions?.(pr), records.readObservations?.(),
    records.readFiledDecisions?.()]).catch(() => undefined);
  if (!reads || reads.some((snapshot) => !snapshot)) return undefined;
  return Object.assign({}, ...reads.map((snapshot) => snapshot!.files)) as Record<string, string>;
}

const counted = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Why the change may not merge yet, in plain words, or nothing when every changed packet has what its lane needs. */
export async function approvalsOwed(input: {
  policy: Policy; level: Policy["level"]; cwd: string; repository: string; base: string; head: string;
  pr: { number: number; author?: string; mergedAt?: string };
  records: Pick<RecordsStore, "readDecisions" | "readObservations" | "readFiledDecisions">;
  forge: Pick<ForgeAdapter, "pullRequestReviews" | "pullRequestCommitters">;
  /** Filled with who counted for each packet, when anything is asked: a run's record key depends on it. */
  counted?: Array<[string, string[]]>;
}): Promise<string | undefined> {
  const { policy, pr, repository } = input;
  if (!policy.approvals || (input.level !== "verify" && input.level !== "assure") || pr.mergedAt) return undefined;
  const changed = await changedPackets(input.cwd, input.base, input.head, policy.paths?.records ?? "tenet")
    .catch(() => undefined);
  // A change with no packet is quick work (R-186). One that cannot be read may be anything.
  const packets: Packet[] = !changed ? [{ lane: "deep" }] : changed.length ? changed : [{ lane: "quick" }];
  const needs = (lane: ApprovalLane) => requiredApprovals(policy, lane).humans;
  if (!packets.some(({ lane }) => needs(lane))) return undefined;
  const person = people(policy);
  const author = pr.author ? person.ofAccount(pr.author) : undefined;
  const reviewed: string[] = [];
  const unread: string[] = [];
  let files: Array<[string, Stored]> = [];
  const stored = await storedRecords(input.records, pr.number);
  if (!pr.author) unread.push("The author is unknown, so no approval counts.");
  else if (!stored) unread.push("The records could not be read, so no approval counts.");
  else {
    files = Object.entries(stored).flatMap(([name, raw]): Array<[string, Stored]> => {
      try { return [[name, JSON.parse(raw) as Stored]]; } catch { return []; }
    });
    const active = decisionRecordFilter(Object.entries(stored), repository);
    const reviews = await input.forge.pullRequestReviews?.(pr.number).catch(() => undefined);
    if (!reviews) unread.push("The pull request's reviews could not be read, so none of them counts.");
    else {
      for (const account of approvingAccounts(reviews, input.head, (review) => active("", { source_kind: "pull_request_review",
        repository, observation: { forge_source_id: review.id, created_at: review.submittedAt,
          content_digest: review.contentDigest, state: review.state } }))) {
        const who = person.ofAccount(account);
        if (who) reviewed.push(who);
      }
    }
  }
  const committers = input.forge.pullRequestCommitters?.bind(input.forge);
  // At `assure` whoever counts, by a review or by a recorded answer, must be known not to have written the change:
  // nobody who has committed to it by now, and no bot. When the committers cannot all be read, nobody counts.
  const wrote = new Set<string>();
  let nobody = false;
  if (input.level === "assure") {
    const writers = await committers?.(pr.number, true).catch(() => undefined);
    if (!writers) {
      nobody = true;
      unread.push("The committers of this change could not all be read, so no approval counts.");
    } else {
      // Every account an owner lists speaks for them, also one that is a bot.
      const accounts = new Set([pr.author ?? "", ...writers, ...(policy.bots ?? []).flatMap((bot) => bot.forge_accounts ?? [])]
        .map((name) => name.toLowerCase()));
      for (const owner of policy.owners ?? []) {
        const who = person.ofOwner(owner.id);
        if (who && owner.forge_accounts?.some((name) => accounts.has(name.toLowerCase()))) wrote.add(who);
      }
    }
  }
  const authorship = await authorshipFacts(files, { owners: policy.owners ?? [], bots: policy.bots ?? [],
    author: pr.author, ...(committers ? { committers: () => committers(pr.number, input.level === "assure") } : {}) });
  const policyDigest = await policyDigestAt(input.cwd, input.base);
  const short = packets.flatMap((packet) => {
    const answers = definers(files, repository, input.level, packet, authorship, policyDigest);
    // A delegate and whoever gave them the right are one person, whether either of them answered or reviewed.
    const same = new Map<string, string>();
    const one = (who: string): string => { const other = same.get(who); return other ? one(other) : who; };
    for (const { actor, giver } of answers) {
      const [from, to] = [person.ofOwner(actor), giver === undefined ? undefined : person.ofOwner(giver)];
      if (from && to && one(from) !== one(to)) same.set(one(from), one(to));
    }
    const defined = answers.flatMap(({ actor }) => person.ofOwner(actor) ?? []);
    // A delegate and whoever gave them the right are one person here too.
    const own = new Set([...wrote].map(one));
    const given = new Set((nobody ? [] : [...defined, ...reviewed]).map(one)
      .filter((who) => !own.has(who) && (!author || who !== one(author))));
    const missing = needs(packet.lane) - given.size;
    input.counted?.push([packet.id ?? "", [...given].sort()]);
    return missing > 0 ? [{ packet, given, missing }] : [];
  });
  // The packet furthest from what it needs is the one to name.
  const worst = short.sort((a, b) => b.missing - a.missing || needs(b.packet.lane) - needs(a.packet.lane) ||
    order.indexOf(b.packet.lane) - order.indexOf(a.packet.lane))[0];
  if (!worst) return undefined;
  const { packet, given, missing } = worst;
  const others = person.all().filter((who) => who !== author && !given.has(who));
  return [
    `approvals: this change is in the ${packet.lane} lane, which needs ${counted(needs(packet.lane), "human decision")}. ` +
      `It has ${given.size}${given.size ? ` (${[...given].sort().join(", ")})` : ""}.`,
    ...(packets.length > 1 && packet.id ? [`That is packet ${packet.id}.`] : []),
    others.length >= missing
      ? `Still needed: ${counted(missing, "approval")} of the latest commit from: ${others.join(", ")}.`
      : `Still needed: ${counted(missing, "approval")}, and tenet.yaml lists too few other people who could give ` +
        `${missing === 1 ? "it" : "them"}: add to \`owners\`.`,
    "The author and bots do not count.",
    ...unread,
  ].join(" ");
}

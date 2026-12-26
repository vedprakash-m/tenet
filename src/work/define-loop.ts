import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { sha256, ulid } from "../core/hash.js";
import { evaluateGate } from "../kernel/gate.js";
import type { Policy } from "../policy/index.js";
import type { Event } from "../types/generated.js";
import type { GateInput } from "../types/cp0050-local-types.js";
import { definitionSubject, routedToApprove } from "../verify/approval.js";
import { thresholdGate, type NextAction } from "../views/next.js";
import { definitionAnswer } from "./approvals.js";
import type { WorkIdentity } from "./records.js";

type Work = Pick<WorkIdentity, "cwd" | "directory" | "packet">;

/** The recorder's ref is fetched by the person or the runner; the CLI never fetches on its own (R-080).
 * Not forced: Git then refuses a history that does not continue the records kept here. */
export const fetchRecordsCommand = "git fetch --no-tags origin refs/tenet/records:refs/tenet/records";

function loops(identity: Work): boolean {
  const { stage, lane } = identity.packet;
  return stage === "define" && (lane === "careful" || lane === "deep");
}

async function currentBytes(identity: Work): Promise<{ definition: string; criteria: string } | null> {
  const digest = (name: string) => readFile(path.join(identity.directory, name))
    .then((bytes) => "sha256:" + sha256(bytes), () => null);
  const definition = await digest("definition.md");
  const criteria = await digest("criteria.json");
  return definition && criteria ? { definition, criteria } : null;
}

/** The newest assigned attempt of a define step, and whether its result was accepted. */
async function newestAttempt(identity: Work, step: string): Promise<{ attempt: number; accepted: boolean }> {
  const attempts = async (folder: string) => {
    const names = await readdir(path.join(identity.cwd, ".tenet", "runs", identity.packet.id, folder)).catch(() => []);
    return names.flatMap((name) => {
      const match = new RegExp(`^define-${step}-(\\d+)\\.json$`).exec(name);
      return match ? [Number(match[1])] : [];
    });
  };
  const attempt = Math.max(0, ...await attempts("assignments"));
  return { attempt, accepted: (await attempts("results")).includes(attempt) };
}

/** The baseline result of the pin for this attempt and this definition, or null when there is none. */
async function currentPin(identity: Work, attempt: number, definitionDigest: string): Promise<string | null> {
  const directory = path.join(identity.directory, "pins");
  for (const name of await readdir(directory).catch(() => [])) {
    if (!name.endsWith(".json")) continue;
    try {
      const pin = JSON.parse(await readFile(path.join(directory, name), "utf8")) as
        { attempt?: unknown; definition_digest?: unknown; baseline?: { result?: unknown } };
      if (pin.attempt === attempt && pin.definition_digest === definitionDigest) return String(pin.baseline?.result);
    } catch { /* A damaged pin counts as none; recording it again reports the conflict. */ }
  }
  return null;
}

/**
 * The define station's one gate evaluation for an accepted review (ALG-07 rows 7 and 8). Returns null when these
 * bytes were already evaluated under this policy. An advance only routes to `approve`; it approves nothing.
 */
export async function reviewGate(
  identity: Work,
  policy: Policy,
  events: readonly Event[],
  accepted: readonly Event[],
  resultDigest: string,
  now: Date,
): Promise<Event | null> {
  if (!loops(identity)) return null;
  const bytes = await currentBytes(identity);
  if (!bytes) return null;
  const subject = definitionSubject(bytes.definition, bytes.criteria);
  const revision = "sha256:" + sha256(await readFile(path.join(identity.cwd, "tenet.yaml")).catch(() => Buffer.alloc(0)));
  if (events.some((event) => event.type === "gate" && event.data?.station === "define" &&
      event.data.policy_revision === revision &&
      (event.data.subject as { digest?: unknown } | undefined)?.digest === subject.digest)) return null;
  const record = [...accepted].reverse().find((event) => event.type === "evidence.recorded" &&
    event.data?.kind === "review")?.data as { result?: unknown; payload?: Record<string, unknown> } | undefined;
  const review = record?.payload;
  const resolved = new Set(Array.isArray(review?.resolved) ? review.resolved : []);
  const open = (Array.isArray(review?.findings) ? review.findings as Array<{ id: string; substantiated?: boolean }> : [])
    .filter((finding) => finding.substantiated === true && !resolved.has(finding.id));
  // With no review record there is nothing to fail: the review is incomplete and a person adjudicates.
  const claims = record ? [{
    id: "review-converged", type: "review-converged", rule: "review-converged", methods: ["review"],
    pass_rule: "binary", selector: {},
  }] : [];
  const gate = evaluateGate({
    policy, claims, decisions: [], subject, evaluated_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    work: { id: identity.packet.id, station: "define", lane: identity.packet.lane },
    evidence: record ? [{ subject, claims: ["review-converged"], method: "review",
      result: open.length || record.result === "fail" ? "fail" : "pass", producer: {} }] : [],
    review: review ? { status: String(review.status), requires_human: review.requires_human === true }
      : { status: "incomplete" },
  } as unknown as GateInput);
  const referenced = new Set([...events, ...accepted].flatMap((event) => event.prev));
  const event: Event = {
    id: ulid(new Date(now.getTime() + accepted.length)),
    prev: [...events, ...accepted].map(({ id }) => id).filter((id) => !referenced.has(id)).sort(),
    type: "gate", work: identity.packet.id, time: gate.evaluated_at, by: "tenet",
    data: {
      station: "define", verdict: gate.verdict, disposition: gate.disposition, subject, policy_revision: revision,
      argument: [{ rule: "review-converged", result: resultDigest, reasons: gate.reasons,
        findings: open.map(({ id }) => id) }],
      evaluated_at: gate.evaluated_at, snapshot: gate.snapshot,
    },
  };
  const limit = policy.stop?.failing_evaluations ?? 3;
  if (thresholdGate([...events, event], "define", limit)?.id === event.id) {
    event.data = { ...event.data, stop: { threshold: "failing_evaluations", value: limit } };
  }
  return event;
}

/** Follows `kit/loops/define.yaml` in place of the station's default "run its first step". */
export async function defineNext<T extends { next_actions: NextAction[] }>(
  identity: Work, events: readonly Event[], projected: T,
): Promise<T> {
  if (!loops(identity) || projected.next_actions[0]?.action !== "run-loop") return projected;
  const id = identity.packet.id;
  const step = (name: string, attempt?: number): NextAction => ({ who: "agent", action: "run-loop",
    command: `tenet assign --step ${name}${attempt ? ` --attempt ${attempt}` : ""} --work ${id}` });
  const answer = (action: NextAction): T => ({ ...projected, next_actions: [action] });
  const bytes = await currentBytes(identity);
  const { verdict } = await definitionAnswer(identity, events);
  const approved = bytes !== null && verdict === "approve";
  if (approved) {
    const tests = await newestAttempt(identity, "tests");
    if (!tests.accepted) return answer(step("tests"));
    const pin = await currentPin(identity, tests.attempt, bytes.definition);
    if (!pin) return answer({ who: "agent", action: "run-loop", command: `tenet record --pin-tests --work ${id}` });
    // A build refuses a pin whose tests were not shown to fail. An environment or a test must change first.
    if (pin !== "fail") {
      return answer({ who: "Owner", action: "tests-not-shown-to-fail",
        command: `tenet assign --step tests --attempt ${tests.attempt + 1} --work ${id}` });
    }
    // The loop ends here, and the build loop runs at the next station.
    return answer({ who: "agent", action: "move", command: `tenet move --work ${id} --to build` });
  }
  if (!bytes) return projected;
  if (verdict === "stop") {
    return answer({ who: "agent", action: "escalate",
      command: `tenet escalate --work ${id} --reason "The Owner answered stop to the definition"` });
  }
  if (verdict === "revise") {
    const previous = await newestAttempt(identity, "shape");
    return answer(step("shape", previous.accepted ? previous.attempt + 1 : undefined));
  }
  // Answers that cannot be ordered approve nothing. These bytes are not asked about again, so only a
  // changed definition or criteria gets a new request.
  if (verdict === "unproven") {
    return answer({ who: "Owner", action: "change-definition-answers-disagree", command: null });
  }
  const subject = definitionSubject(bytes.definition, bytes.criteria).digest;
  const gates = events.filter((event) => event.type === "gate" && event.data?.station === "define")
    .map((event) => ({ id: event.id, data: event.data! }));
  if (routedToApprove(gates, subject)) {
    return answer({ who: "recorder", action: "wait-for-approval-request", command: fetchRecordsCommand });
  }
  const shape = await newestAttempt(identity, "shape");
  const latest = gates.sort((left, right) => left.id < right.id ? -1 : 1).at(-1)?.data;
  if ((latest?.subject as { digest?: unknown } | undefined)?.digest === subject) {
    return answer(step("shape", shape.accepted ? shape.attempt + 1 : undefined));
  }
  return shape.accepted ? answer(step("review")) : projected;
}

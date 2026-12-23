import type { Event, Packet } from "../types/generated.js";
import { jcs } from "../core/hash.js";

export type WorkProjectionInput = {
  alias: string;
  id: string;
  station: string | null;
  status: string | null;
  lane: string | null;
  endpoint: string | null;
};

export type NextAction = {
  who: string;
  action: string;
  command: string | null;
  request?: {
    id: string;
    name: string;
    options: string[];
    evaluation?: string;
    expires?: string;
  };
  card?: {
    evaluation?: string;
    tested_revision: string;
    run: string;
    attempt: number;
    conclusion: string;
    locator: string;
  };
};

export type ProjectedWorkNext = {
  records_revision: string | null;
  work: WorkProjectionInput;
  next_actions: NextAction[];
};

export function projectWork(packet: Packet): WorkProjectionInput {
  const extended = packet as Packet & { ulid?: unknown; "x-ulid"?: unknown };
  const id = typeof extended.ulid === "string"
    ? extended.ulid
    : typeof extended["x-ulid"] === "string"
      ? extended["x-ulid"]
      : packet.id;
  return {
    alias: packet.id,
    id,
    station: packet.stage,
    status: packet.status,
    lane: packet.lane ?? null,
    endpoint: packet.endpoint ?? null,
  };
}

export function thresholdGate(
  events: readonly Event[],
  station: string,
  threshold: number,
): Event | undefined {
  const seen = new Set<string>();
  let count = 0;
  let reached: Event | undefined;
  for (const event of events) {
    if (event.type !== "gate") continue;
    const eventStation = typeof event.data?.station === "string" ? event.data.station : station;
    if (eventStation !== station) continue;
    const evaluation = event.data?.tested_revision ?? event.data?.evaluation ??
      event.data?.subject ?? event.id;
    const key = jcs([
      event.work,
      eventStation,
      evaluation,
      event.data?.policy_revision ?? "",
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (event.data?.verdict === "advance") {
      count = 0;
      reached = undefined;
    } else if (event.data?.disposition === "blocks") {
      count += 1;
      if (count === threshold) reached = event;
    }
  }
  return reached;
}

export function projectNextActions(
  work: WorkProjectionInput,
  events: readonly Event[],
  card?: Record<string, unknown>,
  testedRevision?: string | null,
  assignmentStep?: string,
): NextAction[] {
  const terminal = ["done", "cancelled", "superseded"].includes(work.status ?? "");
  if (terminal) return [];
  const answered = new Set(events
    .filter((event) => event.type === "decision.made")
    .map((event) => String(event.data?.request ?? "")));
  const requests = events.filter((event) =>
    event.type === "decision.requested" && !answered.has(event.id));
  if (requests.length > 0) {
    return requests.map((event) => {
      const options = Array.isArray(event.data?.options)
        ? event.data.options.filter((item): item is string => typeof item === "string")
        : [];
      return {
        who: "Owner",
        action: event.type === "decision.requested" ? "decide" : "resolve",
        command: `tenet decide --work ${work.alias} --option ${options[0] ?? "approve"} ${event.id}`,
        request: {
          id: event.id,
          name: typeof event.data?.name === "string" ? event.data.name : "decision",
          options,
          ...(typeof event.data?.evaluation === "string" ? { evaluation: event.data.evaluation } : {}),
          ...(typeof event.data?.expires === "string" ? { expires: event.data.expires } : {}),
        },
      };
    });
  }
  if (work.status === "blocked" || work.status === "waiting-owner") {
    return [{
      who: "Owner",
      action: "decide",
      command: `tenet decide --work ${work.alias}`,
    }];
  }
  if (work.station === "intake") {
    return [{
      who: "agent",
      action: "move",
      command: `tenet move --work ${work.alias} --to define`,
    }];
  }
  const action = work.station ?? "intake";
  if (action === "intake" && (work.lane === "careful" || work.lane === "deep")) {
    return [{
      who: "agent",
      action: "move",
      command: `tenet move --work ${work.alias} --to define`,
    }];
  }
  const hasAccepted = events.some((event) => event.type === "evidence.recorded" &&
    event.data?.kind === "step-result" && event.data?.station === action);
  if (card && typeof card.tested_revision === "string") {
    if (testedRevision && card.tested_revision !== testedRevision) {
      return [{
        who: "agent",
        action: "ci/wait-for-evidence",
        command: `tenet verify --run-checks --local --work ${work.alias}`,
      }];
    }
    return [{
      who: "agent",
      action: hasAccepted ? "verify" : "assign",
      command: hasAccepted
        ? `tenet status --work ${work.alias}`
        : assignmentStep ? `tenet assign --step ${assignmentStep} --work ${work.alias}` : null,
      card: {
        ...(typeof card.evaluation === "string" ? { evaluation: card.evaluation } : {}),
        tested_revision: card.tested_revision,
        run: typeof card.run === "string" ? card.run : "local",
        attempt: typeof card.attempt === "number" ? card.attempt : 1,
        conclusion: typeof card.conclusion === "string" ? card.conclusion : "unknown",
        locator: `.tenet/runs/${work.alias}/card.json`,
      },
    }];
  }
  return [{
    who: "agent",
    action: action === "close" ? "close" : "run-loop",
    command: assignmentStep ? `tenet assign --step ${assignmentStep} --work ${work.alias}` : null,
  }];
}

export function projectWorkNext(
  packet: Packet,
  events: readonly Event[],
  recordsRevision: string | null,
  card?: Record<string, unknown>,
  testedRevision?: string | null,
  failingEvaluations = 3,
  assignmentStep?: string,
): ProjectedWorkNext {
  const work = projectWork(packet);
  const projected = {
    records_revision: recordsRevision,
    work,
    next_actions: projectNextActions(work, events, card, testedRevision, assignmentStep),
  };
  const station = packet.stage;
  const trigger = thresholdGate(events, station, failingEvaluations);
  const escalationKey = trigger
    ? `escalation:${packet.id}:${station}:${trigger.id}`
    : undefined;
  if (trigger && projected.next_actions.length > 0 &&
      !events.some((event) =>
        event.type === "decision.requested" && event.data?.key === escalationKey)) {
    const escalation = {
      who: "agent",
      action: "escalate",
      command: `tenet escalate --work ${packet.id} --reason "${failingEvaluations} blocking evaluations" --trigger ${trigger.id}`,
    };
    if (!projected.next_actions.some((action) =>
      action.action === "decide" || action.action === "resolve")) {
      projected.next_actions = [escalation];
    }
  }
  return projected;
}

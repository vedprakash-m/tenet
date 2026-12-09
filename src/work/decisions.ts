import { confine, writeAtomic } from "../core/fs.js";
import { jcs, sha256, ulid } from "../core/hash.js";
import { fail } from "../core/output.js";
import { openWorkRequests } from "../views/next.js";
import { refuseWork, staleWork, workFinding } from "./diagnostics.js";
import { consecutiveFailures } from "./routing.js";
import {
  appendEvents, localActor, makeEvent, mutationResult, nowStamp, projectedWork, readOptional, requireWork,
  withWorkLock, workingEvents, writesFor, type WorkOptions,
} from "./store.js";

function authority(actor: string, action: string, reason: string, reply: string): never {
  return refuseWork("TN-WORK-AUTHORITY", { actor, action, reason, who: "the eligible decision-maker", reply });
}

export async function workDecide(context: WorkOptions & { request: string; option: string; reason?: string }) {
  const snapshot = await requireWork(context);
  const request = openWorkRequests(snapshot.events, nowStamp(context)).find(({ id }) => id === context.request);
  if (!request) return staleWork("Decision request", "open", "absent or expired", "selection");
  const option = request.options.findIndex((entry) => entry === context.option ||
    Boolean(entry && typeof entry === "object" && "option" in entry && entry.option === context.option));
  if (option < 0) return refuseWork("TN-USAGE-WORK");
  // The minimal pack defines no local proof rights. A Git author name is not Owner authority.
  return authority(await localActor(context.cwd), "decide", "the request needs an eligible decision",
    context.option === "approve" ? "/tenet approve" : "/tenet pick " + (option + 1));
}

// Depends on unapproved #151 D9. Resolution creates a request for the recorder.
export async function workResolve(context: WorkOptions & { keep: string; reason?: string }) {
  const { work } = await requireWork(context);
  return withWorkLock(context.cwd, work.alias, async () => {
    const snapshot = await requireWork({ ...context, work: work.alias });
    const heads = snapshot.reduced.conflicts.find((group) => group.includes(context.keep));
    if (!heads) return refuseWork("TN-USAGE-WORK");
    const conflict = "sha256:" + sha256(jcs([...heads].sort()));
    const events = await workingEvents(context, snapshot);
    const prior = events.find(({ type, data }) => type === "decision.requested" &&
      data?.name === "resolve-conflict" && data.conflict === conflict && data.kept === context.keep);
    if (prior) return { result: mutationResult(snapshot, events, nowStamp(context), []),
      findings: [workFinding("TN-WORK-DUPLICATE", { event: prior.id })] };
    const event = makeEvent(context, work.alias, events, await localActor(context.cwd), "decision.requested", {
      name: "resolve-conflict", conflict, heads: [...heads].sort(), kept: context.keep, options: ["keep"],
      reply: "/tenet pick 1", ...(context.reason ? { reason: context.reason } : {}),
    });
    const written = await appendEvents(context.cwd, writesFor(snapshot), [event]);
    return { result: mutationResult(snapshot, [...events, event], nowStamp(context), written) };
  });
}

function escalationReport(work: string, station: string, key: string, reason: string): string {
  const section = "{level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: [\"**\"], flags: []}";
  return ["---", "tenet: {spec: 1, doc: escalation, level: L2, version: \"0.1\", owner: \"Owner\"}", "sections:",
    ...["what-was-attempted", "where-it-rubs", "resolution", "completeness-checklist"].map((name) => "  " + name + ": " + section),
    "---", "# Escalation for " + work, "", "## What was attempted", "",
    "Work was paused at " + station + " under " + key + ".", "", "## Where it rubs", "", reason, "",
    "## Resolution", "", "1. Stop.", "2. Resume.", "3. Revise.", "",
    "## Completeness checklist", "", "- [x] Names the work and stop signal.", "- [x] Lists stop first.", ""].join("\n");
}

export async function workEscalate(context: WorkOptions & { reason: string }) {
  const { work } = await requireWork(context);
  return withWorkLock(context.cwd, work.alias, async () => {
    const snapshot = await requireWork({ ...context, work: work.alias });
    if (!snapshot.directory) throw fail("TN-SCHEMA", "This work has no escalation report folder.", "Escalate from a work packet.");
    const events = await workingEvents(context, snapshot);
    const asOf = nowStamp(context);
    const current = projectedWork(snapshot, events, asOf);
    if (!current.station) return staleWork("Station", "known", "unknown", "selection");
    const threshold = (snapshot.policy as { stop?: { failing_evaluations?: number } }).stop?.failing_evaluations;
    const failure = consecutiveFailures(events, work.alias, current.station, threshold);
    const key = ["escalation", work.alias, current.station, failure.trigger ?? "manual:" + ulid(context.now)].join(":");
    const report = snapshot.directory + "/escalations/" + sha256(key) + ".md";
    const old = events.find(({ type, data }) => type === "decision.requested" && data?.key === key);
    if (old) return { result: { ...mutationResult(snapshot, events, asOf, []), report },
      findings: [workFinding("TN-WORK-DUPLICATE", { event: old.id })] };

    const actor = await localActor(context.cwd);
    const existingStatus = events.find(({ type, data }) => type === "work.status" && data?.key === key);
    const status = existingStatus ?? makeEvent(context, work.alias, events, actor, "work.status", { status: "blocked", key });
    const withStatus = existingStatus ? events : [...events, status];
    const request = makeEvent(context, work.alias, withStatus, actor, "decision.requested", {
      name: "escalation", options: ["stop", "resume", "revise"], key, report,
    });
    if (!(await readOptional(context.cwd, report))) {
      await writeAtomic(await confine(report, context.cwd), escalationReport(work.alias, current.station, key, context.reason));
    }
    const written = await appendEvents(context.cwd, writesFor(snapshot), existingStatus ? [request] : [status, request]);
    return { result: { ...mutationResult(snapshot, [...withStatus, request], asOf, written), report } };
  });
}

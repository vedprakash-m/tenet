import path from "node:path";
import { sha256 } from "../core/hash.js";
import { activeLeases } from "../kernel/leases.js";
import { openWorkRequests } from "../views/next.js";
import {
  appendEvents, directoryEntries, localActor, makeEvent, mutationResult, nowStamp, projectedWork, readOptional,
  requireWork, runDirectory, withWorkLock, workingEvents, writesFor, type WorkOptions,
} from "./store.js";

type Action = { effect: string; state: string; action: string };

// Depends on unapproved #151 D10. Resume only appends recoverable local escalation requests.
export async function workResume(context: WorkOptions) {
  const { work } = await requireWork(context);
  return withWorkLock(context.cwd, work.alias, async () => {
    const snapshot = await requireWork({ ...context, work: work.alias });
    const asOf = nowStamp(context);
    const current = await workingEvents(context, snapshot);
    const station = projectedWork(snapshot, current, asOf).station;
    const actions: Action[] = [];
    const written: string[] = [];
    if (snapshot.directory && station) {
      const directory = snapshot.directory + "/escalations";
      for (const entry of await directoryEntries(context.cwd, directory)) {
        if (!entry.isFile() || !/^[a-f0-9]{64}\.md$/.test(entry.name)) continue;
        const report = directory + "/" + entry.name;
        const bytes = await readOptional(context.cwd, report);
        const key = /^Work was paused at [^.\r\n]+ under (escalation:[^.\r\n]+)\.$/m.exec(bytes?.toString("utf8") ?? "")?.[1];
        if (!key || sha256(key) + ".md" !== entry.name || !key.startsWith("escalation:" + work.alias + ":" + station + ":")) continue;
        if (current.some(({ type, data }) => type === "decision.requested" && data?.key === key)) continue;
        const actor = await localActor(context.cwd);
        const status = current.some(({ type, data }) => type === "work.status" && data?.key === key)
          ? [] : [makeEvent(context, work.alias, current, actor, "work.status", { status: "blocked", key })];
        const request = makeEvent(context, work.alias, [...current, ...status], actor, "decision.requested", {
          name: "escalation", options: ["stop", "resume", "revise"], key, report,
        });
        written.push(...await appendEvents(context.cwd, writesFor(snapshot), [...status, request]));
        current.push(...status, request);
        actions.push({ effect: report, state: "recovered", action: "wait for the Owner's decision" });
      }
    }
    const folder = runDirectory(work.alias);
    for (const item of await directoryEntries(context.cwd, folder + "/assignments")) {
      if (!item.isFile() || !/^[a-z0-9-]+-\d+\.json$/.test(item.name)) continue;
      const accepted = await readOptional(context.cwd, folder + "/results/" + item.name);
      if (!accepted) actions.push({ effect: item.name, state: "assignment pending", action: "rerun step after rechecking its inputs" });
    }
    for (const item of await directoryEntries(context.cwd, folder + "/journal")) {
      if (item.isFile()) actions.push({ effect: item.name, state: "acceptance undetermined",
        action: "inspect the acceptance journal and gate before publication" });
    }
    const live = activeLeases(current, asOf);
    if (!live.length && current.some(({ type }) => type === "lease.taken")) {
      actions.push({ effect: "lease", state: "none active", action: "take a lease" });
    }
    for (const request of openWorkRequests(current, asOf)) {
      actions.push({ effect: request.id, state: "request open", action: "wait for an eligible decision" });
    }
    if (await readOptional(context.cwd, folder + "/runner.json")) {
      actions.push({ effect: path.posix.join(folder, "runner.json"), state: "runner receipt", action: "inspect with the runner" });
    }
    return { result: { ...mutationResult(snapshot, current, asOf, written.sort()), actions } };
  });
}

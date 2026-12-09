import { jcs } from "../core/hash.js";
import { fail } from "../core/output.js";
import type { Event } from "../types/generated.js";
import { objectValue, packetAlias, quickAlias } from "../views/next.js";
import { staleWork, workFinding } from "./diagnostics.js";
import {
  appendEvents, makeEvent, mutationResult, nowStamp, readOptional, requireWork,
  withWorkLock, workingEvents, writesFor, type WorkOptions,
} from "./store.js";

const events = new Set(["run.started", "run.steered", "run.ended"]);
const metadata = new Set(["actor_chain", "environment", "usage", "cost", "subrun_summaries"]);
const forbiddenData = /(?:transcript|secret|password|token|credential|authorization|api[_-]?key|private[_-]?key)/i;
const usageNames = new Set(["input_tokens", "output_tokens", "total_tokens"]);

type RunRequest = {
  schema_version: 1;
  type: "run.started" | "run.steered" | "run.ended";
  work: string;
  by: string;
  run_id: string;
  seq: number;
  data: Record<string, unknown>;
};

function unsafe(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(unsafe);
  if (typeof value === "string") return value.includes("\n") || value.includes("\r");
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, entry]) =>
    (forbiddenData.test(key) && !usageNames.has(key)) || unsafe(entry));
}

// Depends on unapproved #151 D13. The draft excludes transcript pointers as well as transcript bytes.
export function parseRunRequest(raw: unknown): RunRequest {
  const request = objectValue(raw);
  const data = objectValue(request.data);
  const identifiers = [request.work, request.by, request.run_id];
  if (Object.keys(request).length !== 7 || request.schema_version !== 1 || typeof request.work !== "string" ||
      (!packetAlias.test(request.work) && !quickAlias.test(request.work)) ||
      typeof request.type !== "string" || !events.has(request.type) || identifiers.some((id) =>
        typeof id !== "string" || !id || /[\r\n\0]/.test(id)) || !Number.isSafeInteger(request.seq) ||
      Number(request.seq) < 0 || data !== request.data || Object.keys(data).some((key) => !metadata.has(key)) || unsafe(data)) {
    throw fail("TN-SCHEMA", "Invalid run request or forbidden metadata.", "Use a typed run event and omit transcripts and secrets.");
  }
  return request as RunRequest;
}

function matches(event: Event, request: RunRequest) {
  return event.work === request.work && event.type === request.type &&
    event.data?.run_id === request.run_id && event.data?.seq === request.seq;
}

export async function recordRun(context: WorkOptions & { file: string }) {
  const raw = await readOptional(context.cwd, context.file);
  if (!raw) throw fail("TN-SCHEMA", "The run request file is missing.", "Pass the local request file to record --run.");
  let input: unknown;
  try { input = JSON.parse(raw.toString("utf8")); }
  catch { throw fail("TN-SCHEMA", "Run request is not valid JSON.", "Supply the typed run request as JSON."); }
  const request = parseRunRequest(input);
  if (context.work !== undefined) {
    const selected = await requireWork(context);
    if (selected.work.alias !== request.work) return staleWork("Run work", selected.work.alias, request.work, "selection");
  }
  return withWorkLock(context.cwd, request.work, async () => {
    const selected = await requireWork({ ...context, work: request.work });
    const current = await workingEvents(context, selected);
    const original = current.find((event) => matches(event, request));
    const payload = { ...request.data, run_id: request.run_id, seq: request.seq };
    if (original) {
      if (jcs(original.data) !== jcs(payload) || original.by !== request.by) {
        throw fail("TN-EV-DUP", "A run retry changes the original event.", "Repeat the original request for this run, type and sequence.");
      }
      return { result: mutationResult(selected, current, nowStamp(context), []),
        findings: [workFinding("TN-WORK-DUPLICATE", { event: original.id })] };
    }
    const event = makeEvent(context, request.work, current, request.by, request.type, payload);
    const written = await appendEvents(context.cwd, writesFor(selected), [event]);
    return { result: mutationResult(selected, [...current, event], nowStamp(context), written) };
  });
}

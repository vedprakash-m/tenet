import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { fail, type Finding } from "../core/output.js";
import { loadKit } from "./kit.js";
import type { Policy } from "./types.js";

type JsonObject = Record<string, unknown>;

export type LoopStep = {
  id: string;
  kind: string;
  card?: string;
  inputs?: string[];
  "x-lane-inputs"?: Record<string, string[]>;
  outputs?: string[];
  tools?: string;
  lanes?: string[];
};

function problem(code: string, words: string, fix: string): Finding {
  return fail(code, words, fix);
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function stationLoop(policy: Policy, station: string): Promise<JsonObject> {
  if (station === "intake") {
    throw problem("TN-USAGE-WORK", "Station intake has no loop to assign.", "Run tenet move --to define, then tenet assign --step shape (shape, review, tests).");
  }
  const kit = await loadKit(policy);
  const filename = path.join(kit.path, "loops", `${station}.yaml`);
  const text = await readFile(filename, "utf8").catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw problem(
        "TN-USAGE-WORK",
        `Station ${station} has no loop to assign.`,
        "Move the work to a station with an agent step.",
      );
    }
    throw error;
  });
  const loop = parse(text) as unknown;
  if (!isObject(loop)) {
    throw problem("TN-SCHEMA", `Loop ${station} is not a mapping.`, "Repair the station loop.");
  }
  return loop;
}

export async function loopStep(policy: Policy, station: string, stepId: string): Promise<LoopStep> {
  const loop = await stationLoop(policy, station);
  const steps = Array.isArray(loop.steps) ? loop.steps : [];
  const step = steps.find((entry) => isObject(entry) && entry.id === stepId);
  if (!step || !isObject(step) || typeof step.kind !== "string") {
    throw problem(
      "TN-USAGE-WORK",
      `Loop ${station} has no step ${stepId}.`,
      "Choose an agent step from the work's station loop.",
    );
  }
  return step as LoopStep;
}

export async function firstLoopStep(
  policy: Policy,
  station: string,
  lane: string | null | undefined,
): Promise<LoopStep | undefined> {
  if (station === "intake") return undefined;
  let loop: JsonObject;
  try {
    loop = await stationLoop(policy, station);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error &&
        error.code === "TN-USAGE-WORK") return undefined;
    throw error;
  }
  return (Array.isArray(loop.steps) ? loop.steps : []).find((entry): entry is LoopStep =>
    isObject(entry) &&
    typeof entry.id === "string" &&
    entry.kind === "agent" &&
    (!Array.isArray(entry.lanes) || entry.lanes.includes(lane ?? ""))) as LoopStep | undefined;
}

export async function agentLoopSteps(
  policy: Policy,
  station: string,
  lane: string | null | undefined,
): Promise<string[]> {
  let loop: JsonObject;
  try {
    loop = await stationLoop(policy, station);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error &&
        error.code === "TN-USAGE-WORK") return [];
    throw error;
  }
  return (Array.isArray(loop.steps) ? loop.steps : []).flatMap((entry) =>
    isObject(entry) && typeof entry.id === "string" && entry.kind === "agent" &&
      (!Array.isArray(entry.lanes) || entry.lanes.includes(lane ?? ""))
      ? [entry.id] : []);
}

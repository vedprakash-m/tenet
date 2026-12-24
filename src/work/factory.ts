import { fail } from "../core/output.js";
import { safeFactoryText } from "../core/schema.js";
import { factorySelectors, loadFactory, routeFactory, type FactoryRoute } from "../policy/factory.js";
import type { Packet } from "../types/generated.js";
import { selectedWork } from "./records.js";

export type FactoryPurpose = "improvement" | "mandatory-replacement" | "containment" | "restoration";
export type FactoryWorkInput = { type: string; purpose?: string; improvement?: string };
export type FactoryRunRecord = { path: string; digest: string; route: FactoryRoute | null };

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function startedFactory(value: unknown): FactoryRunRecord {
  if (!object(value) || value.path !== "factory.yaml" || typeof value.digest !== "string" ||
      !/^sha256:[a-f0-9]{64}$/.test(value.digest) || !Object.hasOwn(value, "route")) {
    throw fail("TN-WORK-STALE", "The run start has invalid factory data.", "Repair the start record or open a new run.");
  }
  if (value.route === null) return { path: value.path, digest: value.digest, route: null };
  const route = value.route;
  if (!object(route) || !safeFactoryText(route.worker) || route.worker.length > 64 || !safeFactoryText(route.role) ||
      !safeFactoryText(route.agent_definition, true) ||
      (route.model !== undefined && !safeFactoryText(route.model, true)) ||
      (route.harness !== undefined && !safeFactoryText(route.harness, true))) {
    throw fail("TN-WORK-STALE", "The run start has invalid factory routing.", "Repair the start record or open a new run.");
  }
  return { path: value.path, digest: value.digest, route: {
    worker: route.worker, role: route.role, agent_definition: route.agent_definition,
    ...(typeof route.model === "string" ? { model: route.model } : {}),
    ...(typeof route.harness === "string" ? { harness: route.harness } : {}),
  } };
}

export function factoryPurpose(input: FactoryWorkInput): { purpose?: FactoryPurpose; improvement?: string } {
  if (input.type !== "factory") {
    if (input.purpose !== undefined || input.improvement !== undefined) {
      throw fail("TN-USAGE-WORK", "A factory purpose belongs only to factory packets.", "Use --type factory.");
    }
    return {};
  }
  const purpose = input.purpose;
  if (purpose !== "improvement" && purpose !== "mandatory-replacement" && purpose !== "containment" && purpose !== "restoration") {
    throw fail("TN-USAGE-WORK", "A factory packet needs a purpose.", "Pass --purpose improvement, mandatory-replacement, containment, or restoration.");
  }
  if (purpose === "improvement" && (typeof input.improvement !== "string" || !input.improvement.trim())) {
    throw fail("TN-USAGE-WORK", "A factory improvement needs R-127 evidence.", "Pass --improvement <reference> for the R-127 evidence.");
  }
  if (purpose !== "improvement" && input.improvement !== undefined) {
    throw fail("TN-USAGE-WORK", "Only a factory improvement takes an improvement reference.", "Remove --improvement or choose --purpose improvement.");
  }
  return { purpose, ...(input.improvement !== undefined ? { improvement: input.improvement } : {}) };
}

export async function recordFactoryRun(
  cwd: string,
  packet: Pick<Packet, "lane"> | string,
  data: Record<string, unknown> = {},
  previous?: Record<string, unknown>,
): Promise<FactoryRunRecord | null> {
  if (previous !== undefined) return Object.hasOwn(previous, "factory") ? startedFactory(previous.factory) : null;
  const factory = await loadFactory(cwd);
  if (!factory) {
    if (["role", "complexity", "route"].some((key) => key in data)) {
      const keys = ["role", "complexity", "route"].filter((key) => key in data).sort().join(", ");
      throw fail("TN-WORK-AUTHORITY", `Run event run.started contains unsupported data keys: ${keys}.`, "Keep only the fixed run-record fields for this event type.");
    }
    return null;
  }
  const supplied = data.route === undefined ? {} : factorySelectors(data.route);
  const lane = typeof packet === "string" ? (await selectedWork(cwd, packet)).packet.lane : packet.lane;
  const selectors = { ...(lane ? { lane } : {}), ...supplied };
  if (data.role !== undefined) selectors.role = String(data.role);
  if (data.complexity !== undefined) selectors.complexity = String(data.complexity);
  return { path: factory.path, digest: factory.digest, route: routeFactory(factory.definition, selectors) };
}

import { fail } from "../core/output.js";
import { factorySelectors, loadFactory, routeFactory, type FactoryRoute } from "../policy/factory.js";
import type { Packet } from "../types/generated.js";
import { selectedWork } from "./records.js";

export type FactoryPurpose = "improvement" | "mandatory-replacement" | "containment" | "restoration";
export type FactoryWorkInput = { type: string; purpose?: string; improvement?: string };
export type FactoryRunRecord = { path: string; digest: string; route: FactoryRoute | null };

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
  const factory = await loadFactory(cwd);
  if (!factory) {
    if (["role", "complexity", "route"].some((key) => key in data)) {
      throw fail("TN-USAGE-WORK", "Run routing needs a factory definition.", "Add factory.yaml or remove the run routing fields.");
    }
    return null;
  }
  const supplied = data.route === undefined ? {} : factorySelectors(data.route);
  const lane = typeof packet === "string" ? (await selectedWork(cwd, packet)).packet.lane : packet.lane;
  const selectors = { ...(lane ? { lane } : {}), ...supplied };
  if (data.role !== undefined) selectors.role = String(data.role);
  if (data.complexity !== undefined) selectors.complexity = String(data.complexity);
  if (selectors.lane === undefined && typeof previous?.lane === "string") selectors.lane = previous.lane;
  if (selectors.role === undefined && typeof previous?.role === "string") selectors.role = previous.role;
  if (selectors.complexity === undefined && typeof previous?.complexity === "string") selectors.complexity = previous.complexity;
  return { path: factory.path, digest: factory.digest, route: routeFactory(factory.definition, selectors) };
}

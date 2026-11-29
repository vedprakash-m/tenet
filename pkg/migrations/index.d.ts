import type { Event, Finding, Work } from "../../dist/types/generated.js";

export function migratePacket(old: unknown, options: {
  sourcePath: string;
  workTypes: readonly string[];
}): { work: Work | null; events: Event[]; problems: Finding[] };

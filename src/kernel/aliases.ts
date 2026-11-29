import { alias } from "../core/hash.js";

export function deriveAlias(ulid: string, existingAliases: Iterable<string>): string {
  const occupied = new Set(existingAliases);
  return "CP-" + alias(ulid, (candidate) => occupied.has("CP-" + candidate));
}

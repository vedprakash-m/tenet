/**
 * Who selected, authored, reviewed, authorized and released a change (R-159, CP-0037). Each role is a kind, never an
 * account or a person's name, and null means nothing recorded proves it.
 */
import { jcs, sha256 } from "../core/hash.js";
import { sameLogin } from "./decisions.js";

/** What a verified careful change recorded about the work itself. */
export type CarefulAuthors = {
  builder_card?: string; judged: boolean; changed_after_result: boolean | null; work_type: string | null;
};
type Kind = "agent" | "person" | null;
export type Attribution = {
  schema_version: 1; integration_commit: string; work: string; work_type: string | null;
  agent_definition: string | null; revision: string; supersedes: null; accepted: true;
  roles: { selection: Kind; authorship: Kind; review: Kind; authorization: Kind; release: Kind };
  changed_after_result: boolean | null;
  /** Nothing recorded proves whether a person edited a change. */
  human_edits: null;
};

/** The work type `tenet new` admitted, or unknown: the packet's own `type` is something else. */
export function nativeWorkType(packet: Readonly<Record<string, unknown>>): string | null {
  const value = packet["x-work-type"];
  return typeof value === "string" && value.length > 0 && value.length <= 64 && !/\p{Cc}/u.test(value) ? value : null;
}

export const attributionPath = (commit: string) => `attribution/${commit}.json`;

export function attributeChange(input: {
  commit: string; work: string; verified: boolean; careful: CarefulAuthors | null | undefined;
  merger?: string | undefined; owners: readonly string[]; bots: readonly string[];
}): Attribution {
  const proven = input.verified ? input.careful ?? null : null;
  const among = (accounts: readonly string[]) => !!input.merger && accounts.some((account) => sameLogin(account, input.merger!));
  const definition = proven?.builder_card ? "builder@" + proven.builder_card : null;
  const body = {
    schema_version: 1 as const, integration_commit: input.commit, work: input.work,
    work_type: input.careful?.work_type ?? null, agent_definition: definition, supersedes: null, accepted: true as const,
    roles: {
      selection: null,
      authorship: definition ? "agent" as const : null,
      review: proven?.judged ? "agent" as const : null,
      authorization: proven ? "person" as const : null,
      // An account listed as a bot is one, whatever else it is listed as.
      release: among(input.bots) ? "agent" as const : among(input.owners) ? "person" as const : null,
    },
    changed_after_result: proven?.changed_after_result ?? null, human_edits: null,
  };
  return { ...body, revision: "sha256:" + sha256(jcs(body)) };
}

export function readAttribution(raw: string | undefined, commit: string): Attribution | null {
  if (raw === undefined) return null;
  try {
    const { revision, ...body } = JSON.parse(raw) as Attribution;
    return body.schema_version === 1 && body.integration_commit === commit && revision === "sha256:" + sha256(jcs(body))
      ? { ...body, revision } : null;
  } catch { return null; }
}

export function attributionShares(records: ReadonlyArray<{ roles?: { authorship?: string | null } } | null>) {
  const count = (kind: string) => records.filter((record) => record?.roles?.authorship === kind).length;
  const agent = count("agent");
  const person = count("person");
  return { agent, person, unknown: records.length - agent - person, total: records.length };
}

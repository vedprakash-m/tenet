/** The shape of an attribution record (CP-0037), here so that views may read it. */
export type Kind = "agent" | "person" | null;
export type Attribution = {
  schema_version: 1; integration_commit: string; work: string; work_type: string | null;
  agent_definition: string | null; revision: string; supersedes: null; accepted: true;
  roles: { selection: Kind; authorship: Kind; review: Kind; authorization: Kind; release: Kind };
  changed_after_result: boolean | null;
  /** Nothing recorded proves whether a person edited a change. */
  human_edits: null;
};

export function attributionShares(records: ReadonlyArray<{ roles?: { authorship?: string | null } } | null>) {
  const count = (kind: string) => records.filter((record) => record?.roles?.authorship === kind).length;
  const agent = count("agent");
  const person = count("person");
  return { agent, person, unknown: records.length - agent - person, total: records.length };
}

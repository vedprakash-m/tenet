export type MergeCandidate = {
  id: string;
  tested_commit: string;
  member_work: readonly string[];
};

/** A point-in-time read from the host, policy, floor and verified records readers. */
export type MergeBasis = {
  target_commit: string;
  policy_digest: string;
  floor_digest: string;
  /** Provenance only. Null means no records ref. Undefined means the ref could not be read. */
  records_tip: string | null | undefined;
  health_basis_digest: string;
  candidate: MergeCandidate;
  waiver_expiries: Readonly<Record<string, string>>;
  required_controls: Readonly<Record<string, string | null>>;
};

type Evaluation = { basis: MergeBasis; passed: boolean };
type Finding = "basis_changed" | "candidate_superseded" | "waiver_expired" |
  "required_control_unavailable" | "evaluation_refused";
type Transition = {
  verdict: "detected" | "re-evaluate" | "unavailable" | "refused";
  basis: MergeBasis | null;
  findings: readonly Finding[];
};

function sameFields(left: Readonly<Record<string, string | null>>, right: Readonly<Record<string, string | null>>): boolean {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && left[key] === right[key]);
}

function sameCandidate(left: MergeCandidate, right: MergeCandidate): boolean {
  return left.id === right.id && left.tested_commit === right.tested_commit &&
    left.member_work.length === right.member_work.length &&
    left.member_work.every((work, index) => work === right.member_work[index]);
}

/** Classify a refreshed basis for reporting. A matching basis supplies no authority to merge. */
export function evaluateMergeTransition(evaluation: Evaluation, current: MergeBasis | null, at: Date): Transition {
  const previous = evaluation.basis;
  const instant = at.getTime();
  if (!current || current.records_tip === undefined || !Number.isFinite(instant)) {
    return { verdict: "unavailable", basis: current, findings: ["required_control_unavailable"] };
  }

  const expiries = [...Object.values(previous.waiver_expiries), ...Object.values(current.waiver_expiries)].map(Date.parse);
  const controls = new Set([...Object.keys(previous.required_controls), ...Object.keys(current.required_controls)]);
  if (expiries.some((expiry) => !Number.isFinite(expiry)) ||
      [...controls].some((control) => !Object.hasOwn(current.required_controls, control) || !current.required_controls[control])) {
    return { verdict: "unavailable", basis: current, findings: ["required_control_unavailable"] };
  }
  if (!sameCandidate(previous.candidate, current.candidate)) {
    return { verdict: "re-evaluate", basis: current, findings: ["candidate_superseded"] };
  }
  if (expiries.some((expiry) => expiry <= instant)) {
    return { verdict: "re-evaluate", basis: current, findings: ["waiver_expired"] };
  }
  if (previous.target_commit !== current.target_commit || previous.policy_digest !== current.policy_digest ||
      previous.floor_digest !== current.floor_digest ||
      previous.health_basis_digest !== current.health_basis_digest ||
      !sameFields(previous.waiver_expiries, current.waiver_expiries) ||
      !sameFields(previous.required_controls, current.required_controls)) {
    return { verdict: "re-evaluate", basis: current, findings: ["basis_changed"] };
  }
  return evaluation.passed
    ? { verdict: "detected", basis: current, findings: [] }
    : { verdict: "refused", basis: current, findings: ["evaluation_refused"] };
}

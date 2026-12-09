import { fail, type Finding } from "../core/output.js";

export class WorkIssue extends Error {
  constructor(readonly finding: Finding, readonly exit: 2 | 4) {
    super(finding.message);
  }
}

// Depends on unapproved #151 D3. Keep this table local until the proposed registry lands.
export const workMessages = {
  "TN-USAGE-WORK": ["No work selected and the current branch is not a work branch.", "Pass --work <alias>, or switch to the work's branch."],
  "TN-WORK-EXISTS": ["Branch {branch} exists but holds no creation intent or packet for {alias}.", "Choose another title, or delete the stray branch."],
  "TN-WORK-EDGE": ["{from} → {to} is not a legal local move for {work}: {reason}.", "{forge}, or move along a loop-back the pack lists."],
  "TN-WORK-STALE": ["{what} changed since {when}: expected {expected}, found {actual}.", "Re-run tenet assign (or the named step) on the current state."],
  "TN-WORK-ATTEMPT": ["Result is for attempt {actual} of {station}/{step}; the newest is {expected}.", "Discard this result; the newer attempt owns the step."],
  "TN-WORK-PIN": ["Independent test pin for {work}: {reason}.", "Have the test writer pin again before build, or escalate."],
  "TN-WORK-AUTHORITY": ["{actor} cannot {action} here: {reason}.", "Ask {who} to post {reply}."],
  "TN-WORK-DUPLICATE": ["Already recorded as {event}; nothing new was written.", "None needed."],
  "TN-WORK-LEASE": ["{owner} holds a lease on {paths} until {expires}.", "Coordinate with {owner}, or wait for the lease to end."],
} as const;

type WorkCode = keyof typeof workMessages;
type Variables = Record<string, string | number>;

export function workFinding(code: WorkCode, vars: Variables = {}): Finding {
  const [summary, hint] = workMessages[code];
  const fill = (text: string) => text.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? key));
  const finding = fail(code, fill(summary), fill(hint));
  return code === "TN-WORK-DUPLICATE" || code === "TN-WORK-LEASE"
    ? { ...finding, severity: "warning" } : finding;
}

type WorkErrorCode = Exclude<WorkCode, "TN-WORK-DUPLICATE" | "TN-WORK-LEASE">;
export function refuseWork(code: WorkErrorCode, vars?: Variables): never {
  throw new WorkIssue(workFinding(code, vars), code === "TN-USAGE-WORK" ? 2 : 4);
}

export function staleWork(what: string, expected: string, actual: string, when = "assignment"): never {
  return refuseWork("TN-WORK-STALE", { what, when, expected, actual });
}

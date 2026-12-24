export { registerCommand, run } from "./cli.js";
export type { CliIo, CommandContext, CommandOption, CommandOutcome, CommandSpec } from "./cli.js";
export { clockNow, utcSeconds, type Clock } from "./core/clock.js";
export { confine, writeAtomic } from "./core/fs.js";
export { catFileBatch, git, lastChangedMap, writeRefFiles, type GitOptions } from "./core/git.js";
export { alias, jcs, sha256, ulid } from "./core/hash.js";
export { fail, result, type Envelope, type Finding, type Severity } from "./core/output.js";
export { readYaml } from "./core/yaml.js";
export {
  normalizeBoard,
  projectBoard,
  renderBoard,
} from "./views/board.js";
export { board, renderSpecsBoard } from "./views/specs-board.js";
export type { BoardSnapshot } from "./views/board-snapshot.js";
export { evaluateGate } from "./kernel/gate.js";
export type {
  BacktestManifest,
  GateInput,
  GateResult,
} from "./types/cp0050-local-types.js";
export { level } from "./commands/level.js";
export { rules } from "./commands/rules.js";
export { ruleMode } from "./policy/modes.js";
export { gateConclusion, type GateOutcome } from "./verify/record.js";
export {
  signReceipt,
  verifyReceipt,
  type ReceiptEnvelope,
  type ReceiptKey,
  type ReceiptVerification,
  type SignedReceipt,
  type SigningAlgorithm,
} from "./core/sign.js";
export {
  personPresentPayload,
  recordCandidate,
  verifyPersonPresent,
  type CandidateInput,
  type CandidateRecord,
  type PersonPresence,
  type PersonPresentInput,
  type PersonPresentRecord,
  type PersonPresentResult,
} from "./verify/attest.js";
export { workMove } from "./work/records.js";
export type { MutationResult, WorkProjection } from "./work/records.js";
export {
  recordRun,
  taskDone,
  workClose,
  workCriteriaBinding,
  workDecide,
  workEscalate,
  workInspect,
  workLease,
  workNew,
  workNext,
  workRelease,
  workResolve,
  workResume,
  workStatus,
} from "./work/operations.js";
export { recordPinTests, workAssign, workResult } from "./work/assignments.js";
export { definitionAnswer, type DefinitionAnswer } from "./work/approvals.js";
export {
  campaignDigest, inheritedApproval, type CampaignDecision, type FallbackReason, type Inheritance, type InheritanceInput,
} from "./verify/campaign-approval.js";
export { buildAgentsMd, skillList } from "./bindings/agents-md.js";

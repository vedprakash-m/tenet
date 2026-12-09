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

import { workNew as workNewCommand } from "./work/create.js";
import { workMove as workMoveCommand } from "./work/operations.js";
import { workStatus as workStatusCommand } from "./work/operations.js";
import { workNext as workNextCommand } from "./work/operations.js";
import { taskDone as taskDoneCommand } from "./work/operations.js";
import { workClose as workCloseCommand } from "./work/operations.js";
import { workDecide as workDecideCommand } from "./work/decisions.js";
import { workResolve as workResolveCommand } from "./work/decisions.js";
import { workEscalate as workEscalateCommand } from "./work/decisions.js";
import { workLease as workLeaseCommand } from "./work/operations.js";
import { workRelease as workReleaseCommand } from "./work/operations.js";
import { workInspect as workInspectCommand } from "./work/operations.js";
import { recordRun as recordRunCommand } from "./work/run.js";
import { skillList as skillListCommand } from "./work/skills.js";
import { buildAgentsMd as buildAgentsMdCommand } from "./install/bindings.js";
import { workResume as workResumeCommand } from "./work/resume.js";

// Depends on unapproved #151 D4.
function workResult<Options, Outcome extends { result?: unknown }>(execute: (options: Options) => Outcome | Promise<Outcome>) {
  return async (options: Options): Promise<Outcome["result"]> => (await execute(options)).result;
}

export const workNew = workResult(workNewCommand);
export const workMove = workResult(workMoveCommand);
export const workStatus = workResult(workStatusCommand);
export const workNext = workResult(workNextCommand);
export const taskDone = workResult(taskDoneCommand);
export const workClose = workResult(workCloseCommand);
export const workDecide = workResult(workDecideCommand);
export const workResolve = workResult(workResolveCommand);
export const workEscalate = workResult(workEscalateCommand);
export const workLease = workResult(workLeaseCommand);
export const workRelease = workResult(workReleaseCommand);
export const workInspect = workResult(workInspectCommand);
export const recordRun = workResult(recordRunCommand);
export const skillList = workResult(skillListCommand);
export const buildAgentsMd = workResult(buildAgentsMdCommand);
export const workResume = workResult(workResumeCommand);

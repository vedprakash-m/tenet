export { registerCommand, run } from "./cli.js";
export type { CliIo, CommandContext, CommandOption, CommandOutcome, CommandSpec } from "./cli.js";
export { clockNow, utcSeconds, type Clock } from "./core/clock.js";
export { confine, writeAtomic } from "./core/fs.js";
export { catFileBatch, git, lastChangedMap, writeRefFiles, type GitOptions } from "./core/git.js";
export { alias, jcs, sha256, ulid } from "./core/hash.js";
export { fail, result, type Envelope, type Finding, type Severity } from "./core/output.js";
export { readYaml } from "./core/yaml.js";
export {
  evaluateGate,
  GatePolicyError,
  incompatiblePolicyGate,
  mergePolicy,
  validateBacktest,
} from "./kernel/gate.js";
export type {
  BacktestManifest,
  GateInput,
  GateResult,
  MergedPolicyClaim,
  PolicyLayer,
} from "./kernel/cp0050-local-types.js";
export {
  changeLevel,
  changeRule,
  modesAtLevel,
  PolicyPromotionError,
  ruleMode,
} from "./policy/modes.js";

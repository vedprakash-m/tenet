export { HOST_DESCRIPTORS, compareUtf16, detectHosts, hostDescriptors } from "./hosts.js";
export { doctor, doctorEvaluation } from "./doctor.js";
export { init } from "./init.js";
export { remove } from "./remove.js";
export { upgrade } from "./upgrade.js";
export { applyPlan, planWriteSet } from "./writes.js";
export { preflight, preflightInit } from "./preflight.js";
export type { CiJobFact, CiMode, DoctorCheck, DoctorCheckName, DoctorDependencies, DoctorEvaluation, DoctorLockVerifier, DoctorOptions, DoctorResult, DoctorTool, DoctorToolRun, HostCapability, HostContext, HostDescriptor, HostWritePlan, InitOptions, InitPlan, InitResult, InitWrote, InstallFinding, InstallManifest, LocalManifest, LocalManifestKey, ManifestBlock, ManifestCreated, ManifestKey, PendingManifest, PendingWrite, PlannedBlock, PlannedHost, PlannedKey, PlannedLocalKey, PreflightAnswers, PreflightEnvironment, PreflightFacts, PreflightOptions, PreflightPrompt, PreflightResult, ProjectKind, RemoveKept, RemoveOptions, RemoveRemoved, RemoveResult, RunnerFact, RunnerKind, UpgradeChanged, UpgradeOptions, UpgradeResult, WriteSet, } from "./types.js";

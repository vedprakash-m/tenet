export type AdapterName = "claude-code" | "copilot-cli" | "command";
export type CapabilityState = "enforced" | "declared" | "none";
export type CostStatus = "known" | "estimated" | "unknown";
export type HostState = "running" | "done" | "failed" | "cancelled";

export type Capabilities = {
	headless: CapabilityState;
	structured_output: CapabilityState;
	usage: CapabilityState;
	cost: CapabilityState;
	path_restriction: CapabilityState;
	network_restriction: CapabilityState;
	tool_isolation: CapabilityState;
	cancel: CapabilityState;
};

export type Cost = {
	amount: number | null;
	unit: string | null;
	status: CostStatus;
	basis?: string;
};

export type Usage = {
	input_tokens?: number;
	output_tokens?: number;
	cost: Cost;
};

export type ProcessIdentity = {
	host: string;
	boot_id: string;
	pid: number;
	started_at: string;
	pgid?: number;
	owns_group?: boolean;
	command: string;
	owned_processes?: Array<{ pid: number; started_at: string }>;
};

export type AdapterStart = {
	run_id: string;
	process_identity: ProcessIdentity;
};

export type AdapterStatus = {
	state: HostState;
	exit_code?: number | null;
	usage?: Usage;
};

export type AdapterOutput = {
	outputs: string[];
	/** The adapter listed every changed file itself, so a file in `outputs` is not a claim by the agent. */
	outputs_collected?: boolean;
	summary: unknown;
	proposed_events?: unknown[];
	evidence?: unknown[];
	"x-judge"?: unknown;
};

export type AdapterLaunch = {
	attempt: number;
	workdir: string;
	card: string;
	skill: string;
	assignment_path: string;
	budget_tokens?: number;
	timeout_minutes: number;
	max_budget_usd?: number;
	keep_transcript: boolean;
	log_path: string;
	environment?: NodeJS.ProcessEnv;
};

export type Adapter = {
	name: AdapterName;
	capabilities(): Capabilities;
	installed(): Promise<boolean>;
	version(): Promise<string | null>;
	start(input: AdapterLaunch): Promise<AdapterStart>;
	status(run_id: string): Promise<AdapterStatus>;
	cancel(run_id: string): Promise<boolean>;
	result(run_id: string): Promise<AdapterOutput>;
};

export type CommandAdapterConfig = {
	argv: string[];
};

export type RunnerConfig = {
	schema_version: 1;
	default_adapter?: AdapterName;
	adapters: {
		"claude-code"?: { executable: string };
		"copilot-cli"?: { executable: string };
		command?: CommandAdapterConfig;
	};
	limits: {
		timeout_minutes: number;
		ci_wait_minutes: number;
		usd_per_step?: number;
	};
	allow_unenforced_usd: boolean;
	transcripts: "drop" | "keep";
};

export type CoreWork = {
	alias: string;
	id: string;
	station: string | null;
	status: string | null;
	lane: string | null;
	endpoint: string | null;
	branch?: string;
};

export type NextAction = {
	who: string;
	action: string;
	command: string | null;
	request?: {
		id: string;
		name: string;
		options?: string[];
		evaluation?: string;
		expires?: string;
	};
	card?: {
		evaluation: string;
		tested_revision: string;
		run?: string;
		attempt?: number;
		conclusion: string;
		locator: string;
	};
};

export type WorkNextResult = {
	records_revision: string | null;
	work: CoreWork;
	next_actions: NextAction[];
};

export type MutationResult = {
	work: CoreWork | null;
	events: string[];
	next: {
		who: string;
		action: string;
		command: string | null;
	} | null;
};

export type WorkNewResult = MutationResult & {
	branch: string | null;
};

export type AssignResult = {
	assignment: {
		schema_version: number;
		work: string;
		station: string;
		step: string;
		attempt: number;
		card: string;
		skill?: string;
		allowed_paths: string[];
		budget_tokens?: number;
		inputs?: Array<{ name: string; source: string; trust: string; hash: string }>;
	};
	digest: string;
	path: string;
};

export type LeaseResult = MutationResult & {
	lease: {
		id: string;
		expires: string;
	};
};

export type RunRecord = {
	schema_version: 1;
	type: "run.started" | "run.steered" | "run.ended";
	work: string;
	by: string;
	run_id: string;
	seq: number;
	data: Record<string, unknown>;
};

export type StartState =
	| "reached"
	| "waiting-human"
	| "waiting-ci"
	| "escalated"
	| "stopped"
	| "failed"
	| "refused";

export type WorkStartResult = {
	work: string;
	state: StartState;
	attempt: number;
	code?: string;
};

export type StartResult = {
	works: WorkStartResult[];
};

export type QualificationCheck = {
	name: string;
	ok: boolean;
};

export type QualificationRecord = {
	adapter: AdapterName;
	version: string;
	platform: NodeJS.Platform;
	ran_at: string;
	checks: QualificationCheck[];
	capabilities: Capabilities;
	host_version_output_digest: string;
};

export type TestedRecord = {
	adapter: AdapterName;
	version: string;
	platform: NodeJS.Platform;
	qualification: string;
};

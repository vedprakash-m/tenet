import type { Attribution } from "../kernel/attribution.js";
// Temporary CP-0008 snapshot seam. These local types cover the operation-specific
// records in the independent fixtures until CP-0049 and CP-0050 publish shared types.
export type BoardSpecSnapshot = {
	path: string;
	section: string;
	level: "L0" | "L1" | "L2" | "L3" | "L4";
	state: "draft" | "blessed" | "rejected" | "deferred";
	flags: string[];
	recorded?: "self" | "forge" | "signed";
	open_conflicts?: string[];
	open_questions?: string[];
	changed_since_rev?: boolean;
};

export type BoardEventSnapshot = {
	id: string;
	prev?: string[];
	type: string;
	work: string;
	time?: string;
	at?: string;
	by?: string;
	data?: Record<string, unknown>;
	[key: string]: unknown;
};

export type BoardWorkSnapshot = {
	id: string;
	title?: string;
	lane?: "express" | "quick" | "careful" | "deep";
	station?: string;
	status?: string;
	branch?: string | null;
	age?: number | string | null;
	depends_on?: string[];
	replay?: string | Record<string, unknown> | null;
	lease?: string | null;
	next_actions?: Array<{
		who: string;
		action: string;
		reason: string;
		command: string;
		dispatch?: boolean | null;
	}>;
	claims?: {
		applicable: string[];
		satisfied: string[];
		waived: string[];
		unsatisfied: string[];
	};
	guarantee?: string | null;
	guarantee_basis?: string | null;
	cost?: BoardCostSnapshot | null;
	run_cost?: BoardCostSnapshot | null;
	created_at?: string;
	updated_at?: string;
	events?: BoardEventSnapshot[];
	justified_station?: string | null;
	tentative?: boolean;
	self_accepted?: boolean;
	changed_since_rev?: boolean;
	changed_since?: boolean;
	reduced?: ReducedWorkSnapshot;
	[key: string]: unknown;
};

export type ReducedWorkSnapshot = {
	state: Record<string, unknown> | null;
	justified_station: string | null;
	tentative_moves: Array<{
		event_id: string;
		station: string;
		time: string;
		deadline: string;
		status: "tentative" | "unjustified";
	}>;
	conflicts: string[][];
	findings: Array<Record<string, unknown>>;
	applied: string[];
	held: string[];
};

export type BoardCostSnapshot = {
	amount?: number | null;
	value?: number | null;
	unit?: string | null;
	status?: "known" | "estimated" | "unavailable";
	source?: string | null;
};

export type BoardDecisionQueueSnapshot = {
	request_id: string;
	work?: string;
	target?: string;
	decision_kind?: string;
	actor_eligible?: boolean;
	expires_at?: string;
	changed_since_rev?: boolean;
	changed_since?: boolean;
	[key: string]: unknown;
};

export type BoardReviewQueueSnapshot = {
	work: string;
	judge?: string;
	round?: number;
	status?: string;
	requires_human?: boolean;
	changed_since_rev?: boolean;
	changed_since?: boolean;
	[key: string]: unknown;
};

export type BoardRunSnapshot = {
	work: string;
	station?: string;
	step?: string;
	attempt?: number;
	adapter?: string;
	started_at?: string;
	[key: string]: unknown;
};

export type BoardRuleEventSnapshot = {
	rule: string;
	mode?: "observe" | "advise" | "enforce";
	refused?: boolean;
	would_block?: boolean;
	overridden?: boolean;
	waived?: boolean;
	not_useful?: boolean;
	false_block?: boolean;
	pr?: number | string;
	changes?: number;
	findings?: number;
	total_checks?: number;
	[key: string]: unknown;
};

export type BoardRuleStatsSnapshot = {
	rule: string;
	changes?: number;
	findings?: number;
	total_checks?: number;
	refusals?: number;
	overrides?: number;
	waivers?: number;
	not_useful?: number;
	false_blocks?: number;
};

export type BoardOutcomeSnapshot = {
	work?: string;
	lane: "express" | "quick" | "careful" | "deep";
	created_at?: string;
	verified_at?: string;
	decided_at?: string;
	endpoint?: "checked" | "integrated" | string;
	lead_time_hours?: number;
	decision_wait_hours?: number;
	presentation_at?: string;
	accepted_answer_at?: string;
	cost?: BoardCostSnapshot | null;
	cost_usd?: number;
	cost_unit?: string;
	cost_source?: string;
	autonomy?: boolean;
	escaped?: boolean;
	escapes?: Array<{ at: string; confirmed: boolean }>;
	escape_at?: string;
	adjudicated_at?: string;
	attribution?: {
		selection?: string | null;
		authorship?: string | null;
		review?: string | null;
		authorization?: string | null;
		release?: string | null;
		human_edits?: number | null;
	};
	[key: string]: unknown;
};

export type BoardTrustSnapshot = {
	observed_at?: string;
	merge_requires_status?: boolean;
	branch_protection_enforced?: boolean;
	[key: string]: unknown;
};

export type BoardObservationSnapshot = {
	id?: string;
	kind: "forge-observation" | "decision-observation" | string;
	schema_version: 1;
	data?: {
		reason?: string;
		forge?: Record<string, unknown>;
		[key: string]: unknown;
	};
	[key: string]: unknown;
};

export type BoardSnapshot = {
	repository?: string;
	branch?: string;
	rev?: string;
	level?: string;
	read?: {
		main: string | null;
		branches: string[];
		records: string | null;
		records_tip?: string | null;
	};
	records_ref_tip_expected?: string | null;
	records_ref_tip_actual?: string | null;
	specs?: BoardSpecSnapshot[];
	pending_blessings?: Array<{
		path: string;
		section: string;
		conflicts: string[];
		open_questions: string[];
	}>;
	spec_debt?: Array<{
		kind: "broken-citation" | "untested-requirement" | "over-budget";
		path: string;
		id: string | null;
		message: string;
	}>;
	works?: BoardWorkSnapshot[];
	merged_works?: BoardWorkSnapshot[];
	events?: BoardEventSnapshot[];
	decisions?: Array<Record<string, unknown>>;
	cp0049_decisions?: Array<Record<string, unknown>>;
	decision_queue?: Array<BoardDecisionQueueSnapshot | string>;
	reviews?: Array<BoardReviewQueueSnapshot | string>;
	review_queue?: Array<BoardReviewQueueSnapshot | string>;
	active_runs?: Array<BoardRunSnapshot | string>;
	areas?: Array<{
		name: string;
		owner: string;
		promises: string[];
		health: string | null;
		readiness: string | null;
		quarantined: boolean;
		waivers: string[];
	}>;
	campaigns?: Array<Record<string, unknown> | string>;
	escalations?: Array<Record<string, unknown> | string>;
	conflicts?: Array<{ work: string; heads: string[] | null } | string>;
	policy?: {
		level?: string;
		rules?: Record<string, "observe" | "advise" | "enforce">;
	};
	modes?: Record<string, "observe" | "advise" | "enforce">;
	rule_events?: BoardRuleEventSnapshot[];
	rule_stats?: BoardRuleStatsSnapshot[];
	trust_observation?: BoardTrustSnapshot | null;
	observations?: BoardObservationSnapshot[];
	forge_observations?: BoardObservationSnapshot[];
	decision_observations?: BoardObservationSnapshot[];
	alpha0_records?: Record<string, unknown>;
	flow_window_days?: number;
	verified_outcomes?: BoardOutcomeSnapshot[];
	/** `attribution/<commit>.json` records, by integrated commit (CP-0037). */
	attributions?: Record<string, Attribution>;
	work_outcomes?: BoardOutcomeSnapshot[];
	findings?: Array<Record<string, unknown>>;
	[key: string]: unknown;
};

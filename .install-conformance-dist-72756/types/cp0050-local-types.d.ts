export type GateLevel = "observe" | "protect" | "verify" | "assure";
export type GateRuleMode = "observe" | "advise" | "enforce";
export type SubjectIdentity = {
    kind: string;
    digest: string;
    base?: string;
};
export type GateStrength = {
    provenance?: string;
    independence?: string;
};
export type GatePassRule = {
    kind: string;
    tolerance?: number;
    rate?: number;
    runs?: number;
};
export type GatePassRuleValue = GatePassRule | string;
export type GateClaim = {
    id: string;
    type: string;
    selector: {
        station?: string;
        lane?: string;
        work_type?: string;
        areas?: string[];
        paths?: string[];
    };
    class: string;
    methods: string[];
    pass_rule: GatePassRuleValue;
    lifetime?: "packet" | "continuing";
    owner?: string;
    waivable?: boolean;
    rule: string;
    required_strength?: GateStrength;
};
export type GateEvidence = {
    id: string;
    subject: SubjectIdentity;
    claims: string[];
    kind?: string;
    method: string;
    cases?: {
        expected: number;
        executed: number;
        passed: number;
        skipped: number;
    };
    result: "pass" | "fail" | "inconclusive" | "skipped" | "unknown";
    strength?: GateStrength;
    producer?: {
        source?: "ci" | "local";
        policy_revision?: string;
    };
    inputs?: Record<string, string>;
    valid_until?: string;
    payload?: Record<string, unknown>;
};
export type GateDecision = {
    id: string;
    kind: "approve" | "waive" | "choose" | "delegate" | "resolve";
    name?: string;
    subject?: SubjectIdentity;
    target?: string;
    claim?: string;
    actor: string;
    author_of_change?: string;
    proof: {
        strength: string;
        via?: string;
        policy_revision?: string;
    };
    scope?: {
        work?: string;
        station?: string;
        acceptance_digest?: string;
        [key: string]: unknown;
    };
    acceptance_digest?: string;
    reason?: string;
    expiry?: string;
};
export type GateWork = {
    id: string;
    station: string;
    lane?: string;
    work_type?: string;
    author_of_change?: string;
    frozen?: boolean;
    in_conflict?: boolean;
    conflict_heads?: string[];
    stop_threshold_met?: {
        threshold: string;
        value: number;
    };
    review_state?: {
        status: string;
        requires_human?: boolean;
        reason?: string;
    };
    rounds_remaining?: number;
    areas?: string[];
    paths?: string[];
};
export type GatePolicy = {
    standard?: string;
    level: GateLevel;
    rules?: Record<string, GateRuleMode>;
    evaluation_inputs?: Record<string, string>;
    areas?: Record<string, unknown>;
};
export type GateInput = {
    evaluated_at: string;
    work: GateWork;
    subject: SubjectIdentity;
    policy: GatePolicy;
    claims: GateClaim[];
    evidence: GateEvidence[];
    decisions: GateDecision[];
    frozen?: boolean;
    conflict?: {
        ids?: string[];
    };
    stop?: {
        threshold: string;
        value: number;
    } | null;
    review?: {
        status: string;
        requires_human?: boolean;
        reason?: string;
    } | null;
    rounds_remaining?: number;
    snapshot?: unknown;
};
export type ClaimGateResult = {
    id: string;
    result: "satisfied" | "waived" | "failed" | "unsatisfied" | "unknown";
    reason?: string;
};
export type GateVerdict = "refuse" | "human gate" | "advance";
export type GateDisposition = "blocks" | "advises" | "records";
export type GateBlocking = {
    row: number;
    rule: string;
    claim_id: string | null;
    reason: string;
};
export type GateNext = {
    who: string | null;
    action: string;
    command?: string | null;
};
export type GateResult = {
    claims: ClaimGateResult[];
    verdict: GateVerdict;
    disposition: GateDisposition;
    lead?: string;
    reasons: string[];
    next: GateNext;
    blocking?: GateBlocking;
    evaluated_at: string;
    snapshot: unknown;
};
export type PolicyLayer = {
    layer: string;
    claim: {
        type: string;
        methods: string[];
        strength?: GateStrength;
        pass_rule: GatePassRuleValue;
    };
};
export type MergedPolicyClaim = {
    methods: string[];
    strength: GateStrength;
    pass_rule: GatePassRule;
};
export type BacktestRow = {
    repository: string;
    pr: number;
    head_sha: string;
    decided_at: string;
    policy_revision: string;
    rules_triggered: string[];
    enforced_refused: boolean;
    independent_adjudication?: {
        warranted: boolean;
        reason: string;
    };
    active_minutes?: number;
    incomplete?: boolean;
};
export type BacktestManifest = {
    schema_version: 1;
    frozen_at: string;
    cohort_size: number;
    prs: BacktestRow[];
    summary?: {
        numerator: number;
        denominator: number;
        coverage: number;
        false_block_rate: number;
        total_active_minutes: number;
        mean_active_minutes_per_pr: number;
    };
};
export type PolicyDecision = {
    id: string;
    kind: string;
    name?: string;
    actor?: string;
    proof?: {
        strength?: string;
    };
    target?: string;
};
export type PolicyChangeResult = {
    previous_level?: GateLevel;
    level?: GateLevel;
    mode_changes: Array<{
        rule: string;
        previous_mode: GateRuleMode;
        mode: GateRuleMode;
    }>;
    warnings: string[];
};

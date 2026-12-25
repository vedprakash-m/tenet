export type Actor = {
    id: string;
    kind: "person" | "agent" | "service";
    roles?: Array<string>;
    keys?: Array<{
        public_key: string;
        added: string;
        revoked?: string;
    }>;
    chain?: Array<string>;
};
export type AgentCard = {
    name: string;
    version: string;
    role: string;
    kind: "creator" | "critic";
    purpose: string;
    inputs: {
        spec_levels: Array<string>;
        sections: Array<string>;
        artifacts: Array<string>;
    };
    outputs: {
        result_schema: string;
        writes?: Array<string>;
    };
    tools?: Array<string>;
    side_effects?: {
        filesystem: string;
        git: string;
        network: string;
    };
    paths?: {
        write: Array<string>;
        deny_read: Array<string>;
        deny_write: Array<string>;
    };
    acts_as?: string | null;
    sponsor?: string | null;
    stop_rules?: Array<string>;
    eval_suite?: string | null;
    criteria?: Array<unknown>;
    independence?: {
        distinct_from: string;
    };
    finding_schema?: string;
    abstain_when?: Array<string>;
};
export type Assignment = {
    schema_version: 1;
    inventory: string;
    skill: "draft-specs";
    project_kind: string;
    views: Array<"vision" | "requirements" | "design" | "experience" | "plan">;
    layout: "one-file" | "separate";
    units: Array<{
        id: string;
        paths: Array<string>;
        views: Array<string>;
    }>;
    question_limit: 10;
    questions: {
        project_kind: Array<string>;
        generic: Array<string>;
    };
    output: {
        paths: Array<string>;
    };
    rules: Array<"no intent from code alone" | "every observed or documented statement cites" | "never resolve a conflict" | "never bless">;
};
export type Board = {
    schema_version: 1;
    work_outcomes?: Array<{
        work: string;
        pr: number;
        lane: "quick" | "careful";
        packet?: string;
        self_accepted?: boolean;
        shared_roles?: Array<{
            actor: string;
            roles: Array<string>;
        }>;
        baseline_source?: "recorded-local";
        title: string;
        created_at: string;
        verified_at: string;
        endpoint: "integrated" | "checked" | "implemented-unverified";
        claims: {
            all_satisfied: boolean;
            unsatisfied: Array<string>;
        };
        evaluation_id: string;
        tested_commit: string;
        signed: boolean;
    }>;
    as_of: string;
    read: {
        main: string | null;
        branches: Array<string>;
        records: string | null;
    };
    pack?: {
        phases?: Array<string>;
    };
    specs: Array<{
        path: string;
        section: string;
        level: "L0" | "L1" | "L2" | "L3" | "L4";
        state: "draft" | "blessed" | "rejected" | "deferred";
        flags: Array<string>;
        recorded?: "self" | "forge" | "signed";
        open_conflicts?: Array<string>;
        open_questions?: Array<string>;
    }>;
    pending_blessings: Array<{
        path: string;
        section: string;
        conflicts: Array<string>;
        open_questions: Array<string>;
    }>;
    spec_debt: Array<{
        kind: "broken-citation" | "untested-requirement" | "over-budget";
        path: string;
        id: string | null;
        message: string;
    }>;
    items?: Array<{
        id: string;
        title: string;
        lane: "express" | "quick" | "careful" | "deep";
        station: string;
        status: string;
        branch: string | null;
        age: number | string | null;
        depends_on: Array<string>;
        replay: string | Record<string, unknown> | null;
        lease: string | null;
        next_actions: Array<{
            who: string;
            action: string;
            reason: string;
            command: string;
            dispatch?: boolean | null;
        }>;
        claims: {
            applicable: Array<string>;
            satisfied: Array<string>;
            waived: Array<string>;
            unsatisfied: Array<string>;
        };
        guarantee: string | null;
        cost: {
            amount: number | null;
            unit: string | null;
            status: "known" | "estimated" | "unavailable";
            source: string | null;
        };
        justified_station?: string | null;
        tentative?: boolean;
        self_accepted?: boolean;
        changed_since?: boolean;
    }>;
    decision_queue?: Array<{
        request_id: string;
        work?: string;
        target?: string;
        decision_kind?: string;
        actor_eligible?: boolean;
        expires_at?: string;
        changed_since?: boolean;
        changed_since_rev?: boolean;
    } | string>;
    review_queue?: Array<{
        work: string;
        judge?: string;
        round?: number;
        status?: string;
        requires_human?: boolean;
        changed_since?: boolean;
        changed_since_rev?: boolean;
    } | string>;
    active_runs?: Array<{
        work: string;
        station?: string;
        step?: string;
        attempt?: number;
        adapter?: string;
        started_at?: string;
    } | string>;
    areas?: Array<{
        name: string;
        owner: string;
        promises: Array<string>;
        health: string | null;
        readiness: string | null;
        quarantined: boolean;
        waivers: Array<string>;
    }>;
    campaigns?: Array<string | {
        id?: string;
        title?: string;
        station?: string;
        read_only?: boolean;
        counts?: {
            total: number;
            automated: number;
            by_hand: number;
            unresolved: number;
            excluded: number;
        };
        halted?: boolean;
        cost_per_outcome?: {
            value: number | null;
            unit: string | null;
            source: string | null;
            status: "known" | "estimated" | "unavailable";
        };
    }>;
    conflicts?: Array<{
        work: string;
        heads: Array<string> | null;
    } | string>;
    flow?: {
        window_days?: number;
        verified_per_week_by_lane?: {
            value: {
                quick: number;
                careful: number;
                deep: number;
                express: number;
            };
            unit: "changes/week";
            sample_size: number;
            unsigned_count?: number;
        };
        lead_time_hours?: {
            median: {
                value: number | null;
                unit: string;
                sample_size: number;
            };
            p85: {
                value: number | null;
                unit: string;
                sample_size: number;
            };
        };
        lane_mix_quick_express_pct?: {
            value: number | null;
            unit: string;
            sample_size: number;
        };
        decision_wait_hours?: {
            median: {
                value: number | null;
                unit: string;
                sample_size: number;
            };
            p85: {
                value: number | null;
                unit: string;
                sample_size: number;
            };
        };
        cost?: {
            value: number | null;
            unit: string | null;
            status: "known" | "estimated" | "unavailable";
            source: string | null;
            sample_size: number;
        };
        escapes?: {
            value: number | null;
            unit: string;
            sample_size: number;
        };
        autonomy_share?: {
            value: number | null;
            unit: string;
            sample_size: number;
        };
        authorship?: {
            agent: number;
            person: number;
            unknown: number;
            total: number;
        };
    };
    escalations?: Array<string | {
        work: string;
        reason: string;
        path?: string;
    }>;
    modes?: Record<string, "observe" | "advise" | "enforce">;
    findings?: Array<{
        code: string;
        severity: "error" | "warning" | "advise";
        rule: string | null;
        file: string | null;
        line: number | null;
        message: string;
        fix: string;
    }>;
    since?: string;
    friction?: Array<{
        rule: string;
        refusals: number;
        overrides: number;
        waivers: number;
        not_useful: number;
        total_checks: number;
        not_useful_pct: number;
        false_blocks: number;
        false_blocks_per_100: number;
        flagged_for_demotion: boolean;
    }>;
    trust?: {
        status: "enforced*" | "detected" | "unavailable";
        observed_at?: string;
    };
    observations?: Array<{
        id?: string;
        kind: string;
        schema_version: 1;
        data?: Record<string, unknown>;
        [key: string]: unknown;
    }>;
};
export type Bundle = {
    schema_version: 1;
    run: {
        id: string;
        attempt: number;
        workflow: string;
        job: string;
        index: number;
    };
    pr?: number;
    tested: {
        commit: string;
        kind: "merge-candidate" | "head";
        head: string;
        base: string;
    };
    checks: Array<{
        name: string;
        exit_code: number | null;
        outcome: string;
        duration_ms: number | null;
        report: string;
        report_sha256: string;
        runner_receipt?: {
            schema_version: 1;
            capability: "built-in-verifier";
            repository: string;
            run_id: string;
            attempt: number;
            check: string;
            slot?: string;
            tested_commit: string;
            base_commit: string;
            executable_sha256: string;
            config_sha256: string;
            report_sha256: string;
            expected_scope_sha256: string;
            edge_digest?: string;
            files: Array<{
                path: string;
                source_sha256: string;
            }>;
            modules: Array<{
                id: string;
                files_parsed: number;
                edge_count: number;
                units?: Array<{
                    id: string;
                    completed: boolean;
                }>;
            }>;
        };
        inputs: Array<unknown>;
        config_digest?: string;
        complete?: boolean | null;
        missing_metadata?: Array<string>;
        base_report?: string;
        base_report_sha256?: string;
        paired_hunks?: {
            base_commit: string;
            tested_commit: string;
            target_commit: string;
            check: string;
            scope_digest: string;
            base_report_sha256: string;
            tested_report_sha256: string;
            hunks: Array<{
                hunk_id: number;
                old_path: string | null;
                new_path: string | null;
                old_start: number;
                old_end: number;
                new_start: number;
                new_end: number;
                old: Array<{
                    rule_id: string;
                    fp_key: string;
                    line: number;
                    end_line: number;
                    symbol: string | null;
                    snippet_hash: string;
                }>;
                new: Array<{
                    rule_id: string;
                    fp_key: string;
                    line: number;
                    end_line: number;
                    symbol: string | null;
                    snippet_hash: string;
                }>;
            }>;
        };
        shard_id?: string;
        slot?: string;
        scope_globs?: Array<string>;
    }>;
};
export type Claim = {
    id: string;
    type: string;
    selector: {
        station?: string;
        lane?: string;
        work_type?: string;
        paths?: Array<string>;
        areas?: Array<string>;
    };
    class?: string;
    methods?: Array<string>;
    pass_rule?: "binary" | {
        rule: string;
        tolerance: number;
    } | {
        rate: number;
        runs: number;
    };
    lifetime?: "packet" | "continuing";
    owner?: string;
    waivable?: boolean;
    state?: "held" | "stale" | "defeated";
};
export type Criteria = {
    schema_version: 1;
    work: string;
    implements: Array<string>;
    acceptance: Array<{
        id: string;
        text: string;
        class: string;
        methods: Array<string>;
        pass_rule: "binary" | {
            rule: string;
            tolerance: number;
        } | {
            rate: number;
            runs: number;
        };
        test_ids: Array<string>;
    }>;
};
export type Decision = {
    id?: string;
    kind: "approve" | "waive" | "choose" | "delegate" | "resolve";
    request_id?: string;
    evaluation_id?: string;
    choice_id?: string;
    subject: {
        kind: string;
        digest: string;
        base?: string;
    };
    target: string;
    scope?: unknown;
    expiry?: string;
    reason?: string;
    risk_reasons?: Array<string>;
    actor: string;
    proof: {
        strength: string;
        via: string;
        policy_revision: string;
        self_accepted?: boolean;
    };
    sig?: string;
    name?: string;
    recorded?: "forge";
    data?: {
        doc: string;
        section: string;
        blessed_digest: string;
        signer: string;
        commit_author: string;
    };
};
export type DurabilityState = {
    schema_version: 1;
    processed_head: string | null;
    as_of: string | null;
    commits: Record<string, {
        integrated_at: string | null;
        time_source: "receipt" | "git" | null;
        work_id: string | null;
        agent_definition: string | null;
        work_type: string | null;
        attribution_revision: string | null;
        added_lines: number | null;
    }>;
    open_lines: Record<string, Array<{
        line: number;
        origin_commit: string;
        origin_path?: string | null;
        origin_line?: number | null;
        integrated_at: string | null;
        attribution_revision?: string | null;
    }>>;
    outcomes: Array<{
        origin_commit: string;
        origin_path: string | null;
        origin_line: number | null;
        changed_in: string;
        kind: "rewritten" | "reverted";
    }>;
    gaps: Array<{
        from_commit: string | null;
        to_commit: string | null;
        path: string | null;
        reason: "lineage-unavailable" | "oversize-path" | "attribution-conflict";
        uncertain_lines: number | null;
    }>;
};
export type Event = {
    id: string;
    prev: Array<string>;
    type: string;
    work: string;
    time?: string;
    by?: string;
    data?: Record<string, unknown>;
    sig?: string;
};
export type Evidence = {
    id?: string;
    subject: {
        kind: string;
        digest: string;
        base?: string;
    };
    claims: Array<string>;
    observation?: {
        type: "external-holdout";
        repository: string;
        tested_commit: string;
        policy_digest: string;
        check: string;
        complete: boolean;
        passed: boolean;
        isolation: "declared";
        check_run_id: number;
        app_id: number;
    };
    kind?: "check" | "measurement" | "attestation" | "observation" | "review" | "proof" | "simulation" | "differential" | string;
    method: string;
    cases?: {
        expected: number;
        executed: number;
        passed: number;
        skipped: number;
    };
    result: "pass" | "fail" | "inconclusive" | "skipped" | "unknown";
    strength?: {
        provenance?: "local" | "ci" | "ci-observed";
        independence?: "self" | "same-definition" | "different-definition" | "different-model-family" | "person";
    };
    producer: {
        source: "ci" | "local";
        verifier_version?: string;
        policy_revision?: string;
        workflow_run?: string;
    };
    inputs?: {
        runner_image?: string;
        lockfile?: string;
        check_definition?: string;
    };
    valid_until?: string;
    payload?: unknown;
    identity?: {
        run: string;
        attempt: number;
    };
};
export type Factory = {
    schema_version?: 1;
    workers: {
        [key: string]: {
            role: string;
            agent_definition: string;
            model?: string;
            harness?: string;
            skills?: Array<string>;
            tool_grants?: Array<string>;
            environment?: string;
            identity?: string;
            channels?: Array<string>;
        };
    };
    routing?: {
        default?: string;
        rules?: Array<{
            worker: string;
            lane?: "express" | "quick" | "careful" | "deep";
            role?: string;
            complexity?: string;
        }>;
    };
    environments?: Record<string, Record<string, unknown> | string>;
    identities?: Record<string, Record<string, unknown> | string>;
    channels?: Record<string, Record<string, unknown> | string>;
    triggers?: Record<string, Record<string, unknown> | string>;
    scorers?: Record<string, Record<string, unknown> | string>;
    comparison_suites?: Record<string, Record<string, unknown> | string>;
    critic_model_families?: Array<string>;
    engine_adapter?: string | {
        id: string;
    };
};
export type Finding = {
    code: string;
    severity: "error" | "warning" | "advise";
    rule: string | null;
    file: string | null;
    line: number | null;
    message: string;
    fix: string;
};
export type HealthBaseline = {
    schema_version: 1;
    entries: Record<string, {
        area: string;
        indicator: string;
        origin?: "observed";
        tool: string;
        tool_version: string;
        config_digest: string;
        scope_digest: string;
        kind: "scalar";
        value?: number;
        numerator?: number;
        denominator?: number;
        reset_seq?: number;
    } | {
        area: string;
        indicator: string;
        origin?: "observed";
        tool: string;
        tool_version: string;
        config_digest: string;
        scope_digest: string;
        kind: "finding_set";
        allowed_counts: Record<string, number>;
        reset_seq?: number;
    }>;
};
export type HealthInput = {
    schema_version: 1;
    coverage: {
        complete: boolean;
        analyzed_paths?: Array<string>;
        analyzed_modules?: Array<string>;
    };
    scope_digest: string;
    entries: Array<{
        area: string;
        indicator: string;
        kind: "scalar";
        population: "area" | "touched" | "sampled_runs";
        unit: string;
        direction: "up" | "down";
        value?: number;
        numerator?: number;
        denominator?: number;
    } | {
        area: string;
        indicator: string;
        kind: "finding_set";
        findings: Array<{
            rule_id: string;
            file: string;
            line: number;
            end_line: number;
            symbol?: string;
            snippet_hash: string;
            hint?: string;
            referenced_paths?: Array<string>;
        }>;
        architecture_graph?: {
            modules: Array<string>;
            edges: Array<{
                from_module: string;
                to_module: string;
            }>;
            module_map_digest?: string;
        };
    }>;
};
export type HealthOverlay = {
    schema_version: 1;
    main_commit: string;
    floor_sha256: string;
    health_basis_digest: string;
    snapshot_sha256: string;
    entries: Record<string, Record<string, never>>;
};
export type IntakeDisposition = {
    id: string;
    prev: Array<string>;
    type: "intake.disposition";
    time: string;
    by: string;
    data: {
        request: string;
        source: string;
        disposition: "admitted";
        reason: string;
        work: string;
        work_created_event: string;
    } | {
        request: string;
        source: string;
        disposition: "linked";
        reason: string;
        work: string;
    } | {
        request: string;
        source: string;
        disposition: "deferred";
        reason: string;
        review_after: string;
    } | {
        request: string;
        source: string;
        disposition: "rejected";
        reason: string;
    } | {
        request: string;
        source: string;
        disposition: "already-resolved";
        reason: string;
        work?: string;
        resolution?: string;
    };
};
export type Interview = {
    questions: Array<{
        id: string;
        text: string;
        answer: string;
        answered_at: string;
    }>;
};
export type Inventory = {
    schema_version: 1;
    revision: string;
    sources: {
        files: Array<{
            path: string;
            kind: "source" | "config" | "test" | "doc" | "ci" | "adr" | "manifest" | "instructions";
            sha256: string;
            lines: number;
        }>;
        skipped: Array<{
            path: string;
            reason: string;
        }>;
    };
    modules: Array<{
        id: string;
        roots: Array<string>;
        languages: Array<string>;
    }>;
    tests: Array<{
        path: string;
        runner: string;
        cases: number;
    }>;
    docs: Array<{
        path: string;
        title: string;
        sections: Array<string>;
        last_changed: string;
    }>;
    owners: Array<{
        pattern: string;
        owners: Array<string>;
    }>;
    ci: Array<{
        path: string;
        commands: Array<string>;
    }>;
    size: {
        source_lines: number;
        areas: number;
        documentation_tokens: number;
    };
    layout: "one-file" | "separate";
    units: Array<{
        id: string;
        paths: Array<string>;
        views: Array<string>;
    }>;
    findings: Array<{
        kind: "dead-path" | "skipped-tests" | "owners-unmatched" | "no-test-report";
        path: string;
        message: string;
    }>;
    observations: {
        reports: Array<{
            path: string;
            sha256: string;
            runner: string;
            cases: number;
        }>;
    };
};
export type Lock = {
    schema_version: 1;
    package: "@vedprakash-m/tenet";
    version: string;
    integrity: string;
    kit_sha256: string;
};
export type Loop = {
    loop: string;
    kind: "station" | "fix";
    applies: {
        station: string;
        lanes: Array<string>;
    };
    limits: {
        rounds?: number;
        steps?: number;
    };
    steps: Array<{
        id: string;
        kind: "agent";
        card: string;
        inputs: Array<string>;
        outputs: Array<string>;
        tools?: string;
        lanes?: Array<string>;
    } | {
        id: string;
        kind: "script";
        run: string;
    } | {
        id: string;
        kind: "human_gate";
        decision: string;
        options: Array<{
            option: string;
            goto: string;
        }>;
    } | {
        id: string;
        kind: "set";
        set: Record<string, string | number>;
        then: string;
    } | {
        id: string;
        kind: "route";
        on: {
            advance: string | {
                if: string;
                goto: string;
                else: string;
            };
            refuse: string | {
                if: string;
                goto: string;
                else: string;
            };
            "human-gate": string | {
                if: string;
                goto: string;
                else: string;
            };
        };
    }>;
};
export type Manifest = {
    schema_version: 1;
    version: string;
    created: Array<{
        path: string;
        sha256: string;
    }>;
    blocks: Array<{
        path: string;
        kind: "markdown" | "yaml";
        marker: string;
    }>;
    keys: Array<{
        path: string;
        pointer: string;
        previous: unknown;
        installed: unknown;
    }>;
};
export type ManifestLocal = {
    schema_version: 1;
    profile_roots: Record<string, string>;
    keys: Array<{
        host: string;
        path: string;
        pointer: string;
        previous: unknown;
        installed: unknown;
        previous_raw?: string;
    }>;
};
export type Pack = {
    pack: string;
    version: string;
    description: string;
    phases: Array<string>;
    stations: Array<{
        id: string;
        phase: string;
    }>;
    loop_backs: Array<{
        from: string;
        to: string;
    }>;
    lanes: Array<string>;
    human_touches: {
        express: number;
        quick: number;
        careful: number;
        deep: number;
    };
    work_types: Array<string>;
    rules_alpha0: Array<{
        id: string;
        observe: "advise" | "enforce";
        protect: "advise" | "enforce";
        verify: "advise" | "enforce";
        assure: "advise" | "enforce";
    }>;
};
export type Packet = {
    id: string;
    title: string;
    type: "feature" | "defect" | "risk" | "debt" | "spec" | "experiment" | "ops" | "agent" | "factory";
    purpose?: "improvement" | "mandatory-replacement" | "containment" | "restoration";
    improvement?: string;
    lane?: "express" | "quick" | "careful" | "deep" | null;
    intent_kind?: "deliver" | "prototype" | "findings-only";
    risk?: {
        data?: "none" | "low" | "medium" | "high";
        access?: "none" | "low" | "medium" | "high";
        effects?: "none" | "low" | "medium" | "high";
        reversibility?: "none" | "low" | "medium" | "high";
        blast_radius?: "none" | "low" | "medium" | "high";
        uncertainty?: "none" | "low" | "medium" | "high";
    };
    priority?: "expedite" | "fixed-date" | "standard" | "background" | null;
    due?: string | null;
    levels?: Array<"L0" | "L1" | "L2" | "L3" | "L4">;
    serves?: Array<string>;
    implements?: Array<string>;
    milestone?: string | null;
    source?: string | null;
    stage: "intake" | "define" | "triage" | "shape" | "commit" | "design" | "plan" | "build" | "verify" | "review" | "validate" | "integrate" | "release" | "observe" | "close";
    status: "active" | "blocked" | "waiting-owner" | "parked" | "done" | "cancelled" | "superseded";
    campaign_target?: string;
    blocked_by?: Array<string>;
    unblocks?: Array<string>;
    superseded_by?: string | null;
    owner_role?: string | null;
    claimed_by?: string | null;
    claim_expires?: string | null;
    appetite?: {
        agent_hours?: number;
        sessions?: number;
        owner_minutes?: number;
    };
    spent?: {
        agent_hours?: number;
        sessions?: number;
        owner_minutes?: number;
    };
    candidate?: {
        base?: string;
        digest?: string;
    } | null;
    endpoint?: null | "delivered" | "released" | "integrated" | "checked" | "implemented-unverified" | "prototype" | "findings-only" | "blocked" | "cancelled" | "superseded";
    history: Array<{
        at: string;
        from?: "intake" | "define" | "triage" | "shape" | "commit" | "design" | "plan" | "build" | "verify" | "review" | "validate" | "integrate" | "release" | "observe" | "close";
        to: "intake" | "define" | "triage" | "shape" | "commit" | "design" | "plan" | "build" | "verify" | "review" | "validate" | "integrate" | "release" | "observe" | "close" | "blocked" | "waiting-owner" | "parked" | "active" | "cancelled" | "superseded";
        by: string;
        reason?: string;
        lane?: "express" | "quick" | "careful" | "deep" | "standard";
        skipped?: Array<"intake" | "define" | "triage" | "shape" | "commit" | "design" | "plan" | "build" | "verify" | "review" | "validate" | "integrate" | "release" | "observe" | "close">;
        receipts?: number;
        gate?: Array<string>;
        override?: string;
        endpoint?: string;
        ledger?: string;
        run?: string;
    }>;
};
export type ProofCard = {
    "x-mutation"?: Array<{
        check: string;
        dimension: string;
        evidence: {
            id?: string;
            subject: {
                kind: string;
                digest: string;
                base?: string;
            };
            claims: Array<string>;
            kind?: "check" | "measurement" | "attestation" | "observation" | "review" | "proof" | "simulation" | "differential" | string;
            method: string;
            cases?: {
                expected: number;
                executed: number;
                passed: number;
                skipped: number;
            };
            result: "pass" | "fail" | "inconclusive" | "skipped" | "unknown";
            strength?: {
                provenance?: "local" | "ci" | "ci-observed";
                independence?: "self" | "same-definition" | "different-definition" | "different-model-family" | "person";
            };
            producer: {
                source: "ci" | "local";
                verifier_version?: string;
                policy_revision?: string;
                workflow_run?: string;
            };
            inputs?: {
                runner_image?: string;
                lockfile?: string;
                check_definition?: string;
            };
            valid_until?: string;
            payload?: unknown;
            identity?: {
                run: string;
                attempt: number;
            };
        };
    }>;
    schema_version: 1;
    evaluation_id: string;
    tested: {
        commit: string;
        kind: "merge-candidate" | "head";
        head: string;
        base: string;
    };
    acceptance_digest: string;
    requirements: Array<{
        id: string;
        excerpt: string;
        state: "draft" | "blessed" | "rejected" | "deferred";
        recorded: "self" | "forge" | "signed";
        flags: Array<string>;
        why: "implements" | "cited-code-changed" | "text-changed" | "same-area";
        tests: {
            expected: number;
            passed: number;
            failed: number;
            skipped: number;
            not_run: number;
        };
    }>;
    items: Array<{
        id: string;
        text: string;
        result: "passed" | "failed" | "not-run" | "no-test" | "skipped";
        coverage: "confirmed" | "not-confirmed";
        tests: {
            expected: number;
            passed: number;
            failed: number;
            skipped: number;
            not_run: number;
        };
        names: Array<string>;
        authorship: "written-here" | "tag-added-here" | "unknown";
        first_failure?: string;
    }>;
    tests: {
        report: "ok" | "missing" | "malformed";
        total: number;
        passed: number;
        failed: number;
        skipped: number;
        failing: Array<string>;
    };
    weakening: {
        found: boolean;
        by: Array<{
            finding: string;
            file: string;
            names: Array<string>;
        }>;
        not_checked: Array<string>;
    };
    workflow_changed: boolean;
    protected: Array<string>;
    blessings_changed: Array<{
        doc: string;
        section: string;
        blessed_by: string;
        commit_author: string;
    }>;
    deltas: Array<{
        doc: string;
        added: number;
        modified: number;
        removed: number;
    }>;
    rules: Array<{
        rule: string;
        mode: "observe" | "advise" | "enforce";
        would_block: boolean;
        reason: string;
    }>;
    badge: "advisory" | "verified-on-ci" | "intent-not-yet-blessed";
    why: Array<{
        text: string;
        class: "checked" | "judge" | "host" | "not-tenet";
    }>;
    degraded: Array<string>;
    health?: {
        totals: {
            holding: number;
            improved: number;
            regressed: number;
            waived: number;
            unknown: number;
            n_a: number;
        };
        sections: {
            blocking_regressed: Array<string>;
            tamper_watch: Array<string>;
            stale: Array<string>;
            config_changed: Array<string>;
            unknown: Array<string>;
            waived: Array<string>;
            advisory_regressed: Array<string>;
            improved: Array<string>;
            holding: Array<string>;
        };
    };
    tamper?: Array<string>;
    overflow_ref?: string;
};
export type SpecFrontMatter = {
    tenet: {
        spec: 1;
        doc: string;
        level: "L0" | "L1" | "L2" | "L3" | "L4";
        version: string;
        owner: string;
        drafted_from?: string;
        drafted_at_rev?: string;
    };
    sections: {
        [key: string]: {
            level?: "L0" | "L1" | "L2" | "L3" | "L4";
            state: "draft" | "blessed" | "rejected" | "deferred";
            digest: string | null;
            blessed_digest?: string | null;
            blessed_at_rev?: string | null;
            anchors?: {
                [key: string]: string;
            };
            applies_to?: Array<string>;
            blessed_copy?: string;
            flags: Array<"edited" | "sources-changed">;
            recorded?: "self" | "forge" | "signed";
            owner?: string;
            blessed_by?: string;
            blessed_at?: string;
        };
    };
};
export type StepAssignment = {
    "x-judge"?: {
        required: boolean;
        instruction: string;
    };
    work: string;
    station: string;
    step: string;
    attempt: number;
    card: string;
    inputs: Array<{
        name: string;
        source: string;
        trust: string;
        hash: string;
    }>;
    allowed_paths: Array<string>;
    budget_tokens: number;
    deadline: string;
};
export type StepResult = {
    "x-judge"?: {
        judged_commit: string;
        judged_tree: string;
        verdict: "accept" | "reject";
        findings: Array<{
            code: string;
            message: string;
            blocking: boolean;
        }>;
    };
    work: string;
    step: string;
    attempt: number;
    assignment_digest: string;
    outputs: Array<string>;
    evidence?: Array<string>;
    proposed_events: Array<{
        id: string;
        prev: Array<string>;
        type: string;
        work: string;
        time?: string;
        by?: string;
        data?: Record<string, unknown>;
        sig?: string;
    } | {
        type: "claim.stated" | "work.changed" | "evidence.recorded";
        data: Record<string, unknown>;
    }>;
};
export type Subject = {
    kind: string;
    digest: string;
    base?: string;
};
export type TenetYaml = {
    standard?: string;
    kit_path?: string | null;
    paths?: {
        records?: string;
    };
    level?: "observe" | "protect" | "verify" | "assure";
    rules?: {
        [key: string]: "observe" | "advise" | "enforce";
    };
    specs?: {
        id_prefix?: string;
        documents?: Array<{
            path: string;
            level: "L0" | "L1" | "L2" | "L3" | "L4";
            owner?: string;
            budget?: number;
        }>;
    };
    holdout?: {
        mode: "external" | "in-repo";
        check?: string;
        app?: number;
    };
    owners?: Array<{
        id: string;
        name: string;
        roles?: Array<string>;
        keys?: Array<{
            public_key: string;
            added: string;
            revoked?: string;
        }>;
        forge_accounts?: Array<string>;
    }>;
    checks?: {
        [key: string]: {
            setup?: Array<string>;
            run: string;
            dimension?: string;
            method?: string;
            report: "junit" | "ctrf" | "go-test-json" | "jest-json" | "none" | "tenet-health-json" | "sarif" | "lcov" | "cobertura" | "mutation";
            report_from?: "file" | "stdout";
            report_path?: string;
            inputs?: Array<string>;
            owner?: string;
            timeout_minutes?: number;
            tool?: {
                name: string;
                version: string;
                config_digest: string;
            };
            suppression_patterns?: Array<string>;
            matrix?: {
                mode: "matrix-agree" | "matrix-distinct";
                shards: Array<{
                    id: string;
                    job: string;
                    index?: number;
                    scope_globs?: Array<string>;
                    required?: boolean;
                }>;
            };
            health_reports?: Array<{
                id: string;
                format: "tenet-health-json" | "sarif" | "lcov" | "cobertura";
                indicators: Array<string>;
            }>;
        };
    };
    ci?: {
        mode: "tenet-workflow" | "existing-job";
        test_workflow?: string;
    };
    stop?: {
        failing_evaluations: number;
    };
    onboard?: {
        exclude?: Array<string>;
    };
    agents?: {
        working_rules: string;
    };
    protect?: Array<string>;
    readiness?: {
        areas?: Record<string, {
            max_run_minutes: number;
        }>;
    };
    areas?: {
        [key: string]: {
            paths?: Array<string>;
            owners?: Array<string>;
            decision_rights?: Array<string>;
            wip?: number;
            dependencies?: Array<string>;
        };
    };
    health?: {
        integration_anchor?: {
            repository: string;
            default_branch: string;
            commit: string;
            sequence: 0;
            health_floor: string;
            approval_pr: number;
        };
        auto_tighten?: boolean;
        waiver_max_days?: number;
        architecture?: {
            modules: Record<string, {
                paths: Array<string>;
                area?: string;
            }>;
        };
        indicators: Record<string, {
            area: string;
            check: string;
            mode?: "observe" | "advise" | "enforce";
            scope_globs: Array<string>;
            exclude_globs: Array<string>;
            owner?: string;
            kind: "scalar";
            population: "area" | "touched" | "sampled_runs";
            unit: string;
            direction: "up" | "down";
            tolerance: {
                kind: "absolute" | "relative-pct";
                value: number;
            };
            min_samples?: number;
            low_sample_under?: number;
        } | {
            area: string;
            check: string;
            mode?: "observe" | "advise" | "enforce";
            scope_globs: Array<string>;
            exclude_globs: Array<string>;
            owner?: string;
            kind: "finding_set";
            scope: "area" | "touched_files" | "touched_lines";
            rule_scope: string;
            max_new: number;
            paired_hunks?: boolean;
        }>;
    };
    bots?: Array<{
        id: string;
        name: string;
        roles?: Array<string>;
        keys?: Array<{
            public_key: string;
            added: string;
            revoked?: string;
        }>;
        forge_accounts?: Array<string>;
    }>;
    approvals?: {
        express?: number;
        quick?: number;
        careful?: number;
        deep?: number;
        protected?: "forge-verified" | "person-present";
    };
    express?: {
        max_files: number;
        max_lines: number;
        per_area_daily: number;
        denied?: Array<string>;
    };
    lane_checks?: {
        express?: Array<string>;
        quick?: Array<string>;
        careful?: Array<string>;
        deep?: Array<string>;
    };
};
export type TestReport = {
    runner: string;
    cases: Array<{
        full_name: string;
        file?: string;
        status: "pass" | "fail" | "skip" | "error";
        attempts: Array<"pass" | "fail" | "skip" | "error">;
        tags: Array<string>;
        duration_ms?: number;
    }>;
};
export type Work = {
    schema_version: 1;
    alias: string;
    ulid: string;
    title: string;
    type: "feature" | "defect" | "risk" | "debt" | "spec" | "experiment" | "ops" | "agent" | "factory" | null;
    work_type: string | null;
    purpose?: "improvement" | "mandatory-replacement" | "containment" | "restoration";
    improvement?: string;
    created: string;
    parent_campaign?: string;
    lane?: "express" | "quick" | "careful" | "deep" | null;
    priority?: "expedite" | "fixed-date" | "standard" | "background" | null;
    due?: string | null;
    levels?: Array<"L0" | "L1" | "L2" | "L3" | "L4">;
    serves?: Array<string>;
    implements?: Array<string>;
    milestone?: string | null;
    source?: string | null;
    blocked_by?: Array<string>;
    unblocks?: Array<string>;
    candidate?: {
        base?: string;
        digest?: string;
    } | null;
    appetite?: {
        agent_hours?: number;
        sessions?: number;
        owner_minutes?: number;
    };
    spent?: {
        agent_hours?: number;
        sessions?: number;
        owner_minutes?: number;
    };
    owner_role?: string | null;
    claimed_by?: string | null;
    "x-legacy-packet"?: Record<string, unknown>;
};

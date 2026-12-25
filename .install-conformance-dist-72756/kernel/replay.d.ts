import type { Event, Finding } from "../types/generated.js";
import { type ReplayPack } from "./reduce.js";
type WireObject = Record<string, unknown>;
export type ReplayTransitionStatus = "justified" | "pending-evidence" | "unjustified";
export type ReplayTransition = {
    event_id: string;
    type: string;
    status: ReplayTransitionStatus;
    reason?: string;
};
export type ReplaySnapshot = {
    work?: string;
    pack?: ReplayPack;
    pending_hours?: number;
    eligible_resolve_ids?: ReadonlySet<string> | readonly string[];
    evidence_store?: unknown;
    all_claims_satisfied?: boolean;
    accepted_without_verification?: boolean;
    [key: string]: unknown;
};
export type ReplayResult = {
    transitions: ReplayTransition[];
    state: (WireObject & {
        endpoint: CloseEndpoint | null;
    }) | null;
    findings: Finding[];
};
export type CloseEndpoint = "checked" | "integrated" | "implemented-unverified" | "cancelled" | "superseded";
export type CloseInput = {
    closed?: boolean;
    merged?: boolean;
    external_close?: boolean;
    all_claims_satisfied?: boolean;
    accepted_without_verification?: boolean;
    closure_kind?: "cancelled" | "superseded" | string | null;
    endpoint?: CloseEndpoint | string | null;
};
export type CandidateObservation = {
    candidate_id: string;
    candidate_revision: string;
    pr_head_satisfies_candidate: boolean;
};
export type TrustGuarantee = "enforced*" | "detected" | "advisory" | "unavailable";
export type TrustObservationInput = WireObject & {
    observation?: unknown;
    trust?: unknown;
    as_of?: string;
};
export type TrustObservation = {
    t1: boolean | null;
    t2: boolean | null;
    t3: boolean | null;
    t4: "enforced" | "declared" | "unknown";
    merge_requires_status: boolean | "unavailable";
    observed_at: string | null;
    stale: boolean;
    guarantee: TrustGuarantee;
    t4_attested?: boolean;
    reasons?: string[];
};
export declare function observeTrust(input: TrustObservationInput, asOf: string): TrustObservation;
export declare function computeCloseEndpoint(input: CloseInput): CloseEndpoint | null;
export declare function replay(history: readonly Event[], snapshot: ReplaySnapshot, asOf: string): ReplayResult;
export declare function replayCandidate(input: {
    candidate_id: string;
    candidate_revision: string;
    pr_head_revision?: string;
    head_revision?: string;
}): CandidateObservation;
export {};

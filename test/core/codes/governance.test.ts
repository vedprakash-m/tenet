import assert from "node:assert/strict";
import test from "node:test";
import { evaluateGate, mergePolicy } from "../../../dist/kernel/gate.js";
import { requirePolicyPromotion } from "../../../dist/policy/modes.js";
import { check } from "../../../dist/specs/check.js";
import { sectionDigest } from "../../../dist/specs/sections.js";
import { makeRequest, recordAnswer } from "../../../dist/verify/decisions.js";
import { workLease, workNew } from "../../../dist/work/operations.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const instant = "2026-12-22T12:00:00Z";
const now = () => new Date(instant);
const subject = { kind: "git-tree", digest: "sha256:" + "1".repeat(64) };
const work = "CP-1234";
const claim = { id: "C-1", type: "test", class: "evidence", selector: {}, methods: ["check"], pass_rule: "binary", rule: "acceptance-passed" };
const gate = (overrides = {}) => ({ evaluated_at: instant, work: { id: work, station: "build" }, subject, policy: { level: "observe" }, claims: [], evidence: [], decisions: [], ...overrides });

test("[AB-1] TN-GATE-APPROVE-NOT-EVIDENCE is emitted when approval substitutes for evidence", () => {
	const result = evaluateGate(gate({ claims: [claim], decisions: [{
		id: "decision", kind: "approve", target: claim.id, actor: "Owner", proof: { strength: "forge-verified" },
	}] }));
	assert.ok(result.claims.some((item) => item.reason === "TN-GATE-APPROVE-NOT-EVIDENCE"));
});

test("[AB-2] TN-GATE-TRUST is emitted for an unsatisfied protected-surface claim", () => {
	const result = evaluateGate(gate({ claims: [{ ...claim, rule: "protected-surfaces" }] }));
	assert.ok(result.reasons.includes("TN-GATE-TRUST"));
	assert.equal(result.verdict, "human gate");
});

test("[AB-3] TN-POLICY-INCOMPATIBLE is emitted for empty policy layers", () => {
	assert.throws(() => mergePolicy([]), (error) => error.code === "TN-POLICY-INCOMPATIBLE");
});

const request = () => makeRequest({
	repository: "example/project", work, target: "C-1", subject, decision_kind: "approve",
	question: "Approve?", choices: [], evaluation_id: "eval-1", policy_revision: "sha256:" + "a".repeat(64),
	allowed_actors: ["Owner"], expires_at: "2026-12-22T13:00:00Z",
});

const event = (created_at = "2026-12-22T12:01:00Z") => ({
	kind: "issue_comment" as const, repository: "example/project", source_id: "42", content_digest: "abc",
	created_at, actor_login: "owner", body: "/tenet approve @eval-1",
});

function snapshot(request: ReturnType<typeof makeRequest>, overrides = {}) {
	return {
		current_evaluation_id: request.evaluation_id,
		current_tested_commit: "a".repeat(40),
		eligible_count: 1,
		presentation: {
			request_id: request.request_id, repository: request.repository, work: request.work,
			evaluation_id: request.evaluation_id, commit: "a".repeat(40), presented_at: instant,
			visible_source_id: "99", proof: {
				owners: [{ id: "Owner", forge_accounts: ["owner"] }], level: "verify", pr_author: "another",
				minimum_strength: "forge-verified",
			},
		},
		...overrides,
	};
}

test("[AB-4] TN-DEC-AMBIGUOUS is emitted when a decision has several eligible presentations", () => {
	const req = request();
	const answer = recordAnswer(req, event(), snapshot(req, { eligible_count: 2 }));
	assert.ok(answer.findings.some((finding) => finding.code === "TN-DEC-AMBIGUOUS"));
	assert.equal(answer.decision, null);
});

test("[AB-5] TN-DEC-EXPIRED is emitted when an authorized answer arrives after expiry", () => {
	const req = request();
	const answer = recordAnswer(req, event("2026-12-22T13:00:00Z"), snapshot(req));
	assert.ok(answer.findings.some((finding) => finding.code === "TN-DEC-EXPIRED"));
	assert.equal(answer.prompt_fresh_decision, true);
});

test("[AB-6] TN-DEC-SELF-VERIFY is emitted for a forge-verified self-approval", () => {
	const req = request();
	const view = snapshot(req);
	const answer = recordAnswer(req, event(), {
		...view, presentation: { ...view.presentation, proof: { ...view.presentation.proof, pr_author: "owner" } },
	});
	assert.ok(answer.findings.some((finding) => finding.code === "TN-DEC-SELF-VERIFY"));
	assert.equal(answer.decision, null);
});

test("[AB-7] TN-POLICY-RULE-DECISION is emitted for an unapproved promotion", () => {
	assert.throws(() => requirePolicyPromotion("tests-not-weakened", "observe", "enforce"), (error) => error.code === "TN-POLICY-RULE-DECISION");
});

test("[AB-8] TN-SPEC-VISION-WAITS-FOR-PRD is emitted when a draft requirement covers blessed vision", async (t) => {
	const repo = await tmpRepo("code-vision");
	t.after(repo.cleanup);
	await repo.write("tenet.yaml", JSON.stringify({
		standard: "0.1.0-alpha.0", kit_path: "kit", paths: { records: "tenet" }, level: "observe",
		specs: { id_prefix: "R", documents: [{ path: "vision.md", level: "L0" }, { path: "specs/prd.md", level: "L1" }] },
		owners: [{ id: "owner", name: "Owner", roles: ["owner"] }],
	}));
	await repo.write("kit/TENET.md", "# Kit\n");
	const vision = "- V-1 Keep a receipt. {origin: asked}\n";
	const copy = "tenet/blessed/tenet__vision.md/vision.md";
	const front = {
		tenet: { spec: 1, doc: "vision", level: "L0", version: "0.1", owner: "owner" },
		sections: { vision: {
			state: "blessed", digest: sectionDigest(vision), flags: [], blessed_copy: copy,
			blessed_digest: sectionDigest(vision), blessed_at_rev: "a".repeat(40), blessed_by: "owner",
			blessed_at: instant, recorded: "self", anchors: {},
		} },
	};
	await repo.write("tenet/vision.md", `---\n${JSON.stringify(front)}\n---\n## vision\n${vision}`);
	await repo.write(copy, vision);
	await repo.write(`${copy}.anchors.json`, "{}");
	const requirement = "- R-1 Keep a printed receipt. {origin: asked; serves: V-1}";
	await repo.write("tenet/specs/prd.md", `---\n${JSON.stringify({
		tenet: { spec: 1, doc: "prd", level: "L1", version: "0.1", owner: "owner" },
		sections: { requirements: { state: "draft", digest: sectionDigest(requirement), flags: [] } },
	})}\n---\n## Requirements\n${requirement}\n`);
	const result = await check({ cwd: repo.path });
	assert.ok(result.findings.some((finding) => finding.code === "TN-SPEC-VISION-WAITS-FOR-PRD" && finding.severity === "warning"));
});

async function workRepo(t: { after: (fn: () => Promise<void>) => void }) {
	const repo = await tmpRepo("code-work");
	t.after(repo.cleanup);
	await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nkit_path: kit\nlevel: observe\n");
	repo.git(["add", "."]);
	repo.git(["commit", "--quiet", "-m", "base"]);
	return repo;
}

test("[AB-9] TN-WORK-EXISTS is emitted when the target branch already exists", async (t) => {
	const repo = await workRepo(t);
	repo.git(["branch", "tenet/CP-0001-existing-branch"]);
	await assert.rejects(workNew({
		title: "Existing branch", type: "feature", workType: "feature", base: "HEAD",
	}, { cwd: repo.path, now, actor: "Owner" }), (error) => error.code === "TN-WORK-EXISTS");
});

test("[AB-10] TN-WORK-LEASE is emitted when another actor still holds a lease", async (t) => {
	const repo = await workRepo(t);
	const created = await workNew({
		title: "Lease coverage", type: "feature", workType: "feature", base: "HEAD",
	}, { cwd: repo.path, now, actor: "Owner" });
	const selector = created.result.work?.alias;
	assert.ok(selector);
	await workLease(selector, { paths: ["src/**"], minutes: 10 }, { cwd: repo.path, now, actor: "First" });
	const second = await workLease(selector, { paths: ["test/**"], minutes: 10 }, {
		cwd: repo.path, now: () => new Date("2026-12-22T12:00:01Z"), actor: "Second",
	});
	assert.ok(second.findings.some((finding) => finding.code === "TN-WORK-LEASE" && finding.severity === "warning"));
});

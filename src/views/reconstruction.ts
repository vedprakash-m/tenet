import { catFileBatch, git } from "../core/git.js";

type JsonRecord = Record<string, unknown>;

export type WorkReconstruction = {
	records_revision: string;
	work: string;
	authorization: {
		state: "authorized" | "unknown";
		actor: string | null;
		target: string | null;
		tested_revision: string | null;
		request_id: string | null;
		source: string | null;
	};
	checks: {
		state: "passed" | "failed" | "unknown";
		evaluation_id: string | null;
		tested_revision: string | null;
		total: number | null;
		passed: number | null;
		failed: number | null;
		skipped: number | null;
		badge: string | null;
		degraded: string[];
		source: string | null;
	};
	disposition: {
		may_proceed: boolean | null;
		reason: string;
	};
	unknowns: Array<{ question: string; resolver: string }>;
	sources: string[];
};

function record(value: unknown): JsonRecord | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as JsonRecord)
		: null;
}

function text(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

function number(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strings(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((entry): entry is string => typeof entry === "string")
		: [];
}

function safeWork(work: string): string {
	if (!/^pr-[1-9][0-9]*$/.test(work)) {
		throw new Error("work must be a pull-request work ID such as pr-144");
	}
	return work;
}

async function storedFiles(cwd: string, tip: string, work: string): Promise<Map<string, JsonRecord>> {
	const prefixes = [`proof/${work}/`, "decisions/", "observations/"];
	const names = (
		await git(["ls-tree", "-r", "--name-only", tip, "--", ...prefixes], { cwd })
	)
		.split(/\r?\n/)
		.filter((name) => name.endsWith(".json") || name.endsWith("latest"));
	const files = new Map<string, JsonRecord>();
	const contents = await catFileBatch(tip, names, { cwd });
	for (const [name, bytes] of contents) {
		const raw = Buffer.from(bytes).toString("utf8");
		try {
			const value = record(JSON.parse(raw));
			if (value) files.set(name, value);
		} catch (error) {
			throw new Error(
				`Invalid records JSON at ${name}: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
	}
	return files;
}

function acceptedDecision(
	files: ReadonlyMap<string, JsonRecord>,
	work: string,
	evaluationId: string | null,
	testedRevision: string | null,
): { value: JsonRecord; path: string } | null {
	const decisions = [...files.entries()].flatMap(([path, raw]) => {
		if (!path.startsWith(`observations/${work}/`) || raw.kind !== "decision-observation")
			return [];
		const data = record(raw.data);
		const decision = data ? record(data.decision) : null;
		const observation = data ? record(data.observation) : null;
		if (!decision) return [];
		const boundEvaluation = text(decision.evaluation_id);
		const subject = record(decision.subject);
		const boundRevision = subject ? text(subject.digest) : null;
		if (evaluationId && boundEvaluation !== evaluationId) return [];
		if (testedRevision && boundRevision !== testedRevision) return [];
		return [{
			path,
			value: decision,
			createdAt: observation ? text(observation.created_at) : null,
		}];
	});
	decisions.sort((left, right) =>
		(left.createdAt ?? "").localeCompare(right.createdAt ?? ""),
	);
	const selected = decisions.at(-1);
	return selected ? { value: selected.value, path: selected.path } : null;
}

function matchingRequest(
	files: ReadonlyMap<string, JsonRecord>,
	work: string,
	evaluationId: string | null,
): { value: JsonRecord; path: string } | null {
	for (const [path, value] of files) {
		if (
			path.startsWith("decisions/requests/") &&
			value.work === work &&
			(!evaluationId || value.evaluation_id === evaluationId)
		) {
			return { value, path };
		}
	}
	return null;
}

export async function reconstructWork(
	cwd: string,
	inputWork: string,
): Promise<WorkReconstruction> {
	const work = safeWork(inputWork);
	const tip = (
		await git(["rev-parse", "--verify", "refs/tenet/records^{commit}"], { cwd })
	).trim();
	const files = await storedFiles(cwd, tip, work);
	const latestPath = `proof/${work}/latest`;
	const latest = files.get(latestPath);
	const evaluationId = latest ? text(latest.evaluation_id) : null;
	const run = latest ? text(latest.id) : null;
	const attempt = latest ? number(latest.attempt) : null;
	const proofPath =
		evaluationId && run && attempt !== null
			? `proof/${work}/${evaluationId}/${run}-${attempt}.json`
			: null;
	const proof = proofPath ? files.get(proofPath) : undefined;
	const tested = proof ? record(proof.tested) : null;
	const testedRevision = tested ? text(tested.head) ?? text(tested.commit) : null;
	const tests = proof ? record(proof.tests) : null;
	const blockingRules = proof
		? (Array.isArray(proof.rules) ? proof.rules : []).filter((rule) => {
				const value = record(rule);
				return value?.would_block === true;
			})
		: [];
	const degraded = proof ? strings(proof.degraded) : [];
	const decision = acceptedDecision(files, work, evaluationId, testedRevision);
	const request = matchingRequest(files, work, evaluationId);
	const authorizationSource = decision?.path ?? null;
	const actor = decision ? text(decision.value.actor) : null;
	const target = decision ? text(decision.value.target) : null;
	const requestId = decision ? text(decision.value.request_id) : null;
	const passed = tests ? number(tests.passed) : null;
	const failed = tests ? number(tests.failed) : null;
	const skipped = tests ? number(tests.skipped) : null;
	const total = tests ? number(tests.total) : null;
	const checksState =
		!proof
			? "unknown"
			: failed === 0 && blockingRules.length === 0 && degraded.length === 0
				? "passed"
				: "failed";
	const authorized = decision !== null;
	const mayProceed =
		!proof || !decision
			? proof && decision
				? checksState === "passed"
				: null
			: checksState === "passed";
	const unknowns: Array<{ question: string; resolver: string }> = [];
	if (!proof) {
		unknowns.push({ question: "exact-head proof is missing", resolver: "CI recorder" });
	} else if (checksState === "failed") {
		unknowns.push({ question: "the exact-head checks do not satisfy the gate", resolver: "change author and check owner" });
	}
	if (!decision) {
		const actors = request ? strings(request.value.allowed_actors) : [];
		unknowns.push({
			question: "the exact-evaluation authorization is missing",
			resolver: actors.length > 0 ? actors.join(", ") : "Owner",
		});
	}
	return {
		records_revision: tip,
		work,
		authorization: {
			state: authorized ? "authorized" : "unknown",
			actor,
			target,
			tested_revision: testedRevision,
			request_id: requestId,
			source: authorizationSource,
		},
		checks: {
			state: checksState,
			evaluation_id: evaluationId,
			tested_revision: testedRevision,
			total,
			passed,
			failed,
			skipped,
			badge: proof ? text(proof.badge) : null,
			degraded,
			source: proofPath,
		},
		disposition: {
			may_proceed: mayProceed,
			reason: mayProceed === true
				? "Exact-head proof passed and an accepted decision is bound to the same evaluation and revision."
				: mayProceed === false
					? "The records ref contains a failed or degraded check result for the bound revision."
					: "The records ref cannot prove both authorization and the exact-head checks.",
		},
		unknowns,
		sources: [...new Set([latestPath, proofPath, authorizationSource, request?.path])]
			.filter((source): source is string => source !== null),
	};
}

import path from "node:path";
import { pathToFileURL } from "node:url";
import { git, selectedOutcomes, validTime } from "./pilot-metrics.mjs";

function options(args) {
	const result = { cwd: process.cwd(), ref: "origin/main", records: "refs/tenet/records", asOf: new Date().toISOString(), limit: null, json: false };
	for (let index = 0; index < args.length; index++) {
		const key = args[index];
		if (key === "--json") { result.json = true; continue; }
		const value = args[++index];
		if (value === undefined) throw new Error(`${key} needs a value`);
		if (key === "--cwd") result.cwd = value;
		else if (key === "--ref") result.ref = value;
		else if (key === "--records-ref") result.records = value;
		else if (key === "--as-of") result.asOf = value;
		else if (key === "--limit") result.limit = Number(value);
		else throw new Error(`unknown option: ${key}`);
	}
	if (validTime(result.asOf) === null) throw new Error(`invalid --as-of: ${result.asOf}`);
	if (result.limit !== null && (!Number.isInteger(result.limit) || result.limit < 1)) throw new Error("--limit must be a positive integer");
	return result;
}

function readBoard(cwd, ref) {
	try {
		const tip = git(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
		const board = JSON.parse(git(cwd, ["show", `${tip}:board/board.json`]));
		if (board.schema_version !== 1) throw new Error("records board schema_version must be 1");
		return { tip, board };
	} catch (error) {
		return { tip: null, board: null, error: error.message };
	}
}

function packet(cwd, commit, id) {
	let rows;
	try {
		rows = git(cwd, ["ls-tree", "-d", "--name-only", `${commit}:tenet/packets`]).split("\n");
	} catch {
		return null;
	}
	const directory = rows.find((row) => row.startsWith(`${id}-`));
	if (!directory) return null;
	// A folder can hold a contract without a packet: it then names no lane, so nothing counts because of it.
	if (!git(cwd, ["ls-tree", "--name-only", commit, "--", `tenet/packets/${directory}/packet.yaml`]).trim()) return null;
	const content = git(cwd, ["show", `${commit}:tenet/packets/${directory}/packet.yaml`]);
	const lane = /^lane:\s*(\S+)/m.exec(content)?.[1] ?? null;
	const endpoint = /^endpoint:\s*(\S+)/m.exec(content)?.[1] ?? null;
	return { id, lane: ["quick", "careful", "deep", "express"].includes(lane) ? lane : null, endpoint: endpoint === "null" ? null : endpoint };
}

function identify(cwd, commit, title) {
	const ids = [...new Set((title.match(/CP-\d{4}/g) ?? []))];
	if (ids.length === 0) {
		const changed = git(cwd, ["diff", "--name-only", `${commit}^1`, commit]);
		for (const match of changed.matchAll(/tenet\/packets\/(CP-\d{4})-/g)) ids.push(match[1]);
	}
	return [...new Set(ids)].map((id) => packet(cwd, commit, id)).filter(Boolean);
}

function outcomeFor(outcomes, pr, packets) {
	const direct = outcomes.filter((outcome) =>
		outcomePr(outcome) === pr ||
		outcome.work === `pr-${pr}` ||
		packets.some((item) => outcome.work === item.id));
	return direct[0] ?? null;
}

function outcomePr(outcome) {
	if (Number.isInteger(outcome?.pr)) return outcome.pr;
	const match = /^pr-(\d+)$/.exec(outcome?.work ?? "");
	return match ? Number(match[1]) : null;
}

function claimsSatisfied(outcome) {
	if (outcome.all_claims_satisfied === false || outcome.claims?.all_satisfied === false) return false;
	if (Array.isArray(outcome.claims?.unsatisfied) && outcome.claims.unsatisfied.length > 0) return false;
	if (outcome.all_claims_satisfied === true || outcome.claims?.all_satisfied === true) return true;
	return Array.isArray(outcome.claims?.unsatisfied) ? outcome.claims.unsatisfied.length === 0 : null;
}

function failedOutcome(outcome) {
	return claimsSatisfied(outcome) === false ||
		(typeof outcome.endpoint === "string" && !["checked", "integrated"].includes(outcome.endpoint));
}

function rawAt(outcome, asOf) {
	const time = validTime(outcome.verified_at ?? outcome.decided_at);
	return time === null || time < asOf;
}

/** What a careful row must disclose wherever it is shown. */
function carefulLabels(outcome) {
	return [
		...(outcome.signed === false ? ["unsigned"] : []),
		...(outcome.self_accepted ? ["self-accepted"] : []),
		...(outcome.shared_roles ?? []).map((entry) => `shared roles: ${entry.actor} (${entry.roles.join(", ")})`),
		...(outcome.baseline_source === "recorded-local" ? ["baseline recorded locally. CI did not rerun it"] : []),
	];
}

export function classify(pr, packetRows, outcome) {
	const lane = outcome?.lane ?? (packetRows.length === 1 ? packetRows[0].lane : null);
	const missing = [];
	if (!lane) missing.push("lane not identifiable");
	else if (!["careful", "quick"].includes(lane)) return { status: "out-of-scope", lane, missing: [`lane ${lane} is not careful or quick`] };
	if (!outcome) {
		missing.push("work outcome", "checked/integrated endpoint", "claims satisfied", "verification time");
		return { status: "missing", lane, missing };
	}
	if (!["checked", "integrated"].includes(outcome.endpoint)) missing.push("checked/integrated endpoint");
	if (claimsSatisfied(outcome) !== true) missing.push("claims satisfied");
	if (validTime(outcome.verified_at ?? outcome.decided_at) === null) missing.push("verification time");
	return { status: missing.length ? "missing" : "verified", lane, missing };
}

function markdown(report) {
	const lines = [
		"# 0.1.0 announcement gate",
		"",
		`History: \`${report.history.ref}\` at \`${report.history.tip}\`. Records: ${report.records.tip ? `\`${report.records.tip}\`` : "unavailable"}. As of: ${report.as_of}.`,
		"",
		`Verified careful/quick: **${report.counts.verified}** (${report.counts.unsigned} unsigned); missing: **${report.counts.missing}**; out of scope: **${report.counts.out_of_scope}**.`,
		"",
		"The kernel counts only `checked`/`integrated` with satisfied claims. A merge, CI pass or packet `closed` alone is not a verified change. This report does not infer evidence from a merge.",
		"",
		"| PR | Merged | Lane | Status | Signature | Missing | Title |",
		"|---|---|---|---|---|---|---|",
	];
	for (const row of report.rows) {
		lines.push(`| [#${row.pr}](https://github.com/vedprakash-m/tenet/pull/${row.pr}) | ${row.merged.slice(0, 10)} | ${row.lane ?? "unknown"} | ${row.status} | ${(row.labels?.join("; ") ?? row.signature ?? "unknown").replaceAll("|", "&#124;")} | ${row.missing.join("; ") || "none"} | ${row.title.replaceAll("|", "&#124;").slice(0, 95)} |`);
	}
	return `${lines.join("\n")}\n`;
}

export function report(cwd, ref, recordsRef, asOf, limit) {
	const tip = git(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
	const raw = git(cwd, ["log", "--first-parent", "--format=%H%x09%P%x09%cI%x09%s%x09%b%x00", tip]);
	const records = readBoard(cwd, recordsRef);
	const selected = records.board
		? selectedOutcomes(records.board, -Infinity, validTime(asOf))
		: [];
	// A rebase can leave no pull request number in the commit message.
	const byCommit = new Map(selected
		.filter((outcome) => outcome.tested_commit && outcomePr(outcome) !== null && outcome.endpoint === "integrated" && claimsSatisfied(outcome) === true)
		.map((outcome) => [outcome.tested_commit, outcome]));
	const rawByCommit = new Map();
	for (const outcome of [
		...(records.board?.work_outcomes ?? []),
		...(records.board?.verified_outcomes ?? []),
	]) {
		if (!outcome?.tested_commit || !rawAt(outcome, validTime(asOf))) continue;
		const entries = rawByCommit.get(outcome.tested_commit) ?? [];
		entries.push(outcome);
		rawByCommit.set(outcome.tested_commit, entries);
	}
	const legacySelected = selected.filter((outcome) => !outcome.tested_commit);
	const candidates = new Map();
	for (const [order, item] of raw.split("\0").entries()) {
		const [commit, parents, merged, subject, ...body] = item.trim().split("\t");
		if (!commit || !parents) continue;
		const oneParent = !parents.includes(" ");
		const linked = byCommit.get(commit);
		const match = oneParent ? / \(#(\d+)\)$/.exec(subject) : /^Merge pull request #(\d+)/.exec(subject);
		const raw = (rawByCommit.get(commit) ?? []).find((outcome) => failedOutcome(outcome) && outcomePr(outcome) !== null);
		const pr = outcomePr(linked) ?? outcomePr(raw) ?? Number(match?.[1]);
		if (!Number.isSafeInteger(pr) || pr < 1) continue;
		const exact = selected.find((outcome) => outcome.tested_commit === commit && outcomePr(outcome) === pr && claimsSatisfied(outcome) === true);
		const priority = exact || raw ? 3 : !oneParent ? 2 : 1;
		const previous = candidates.get(pr);
		if (previous && previous.priority >= priority) continue;
		candidates.set(pr, { pr, commit, oneParent, merged, subject, body, order, priority });
	}
	const rows = [];
	const ordered = [...candidates.values()].sort((left, right) => left.order - right.order);
	for (const { pr, commit, oneParent, merged, subject, body } of limit ? ordered.slice(0, limit) : ordered) {
		const title = oneParent ? subject : body.join("\t").split("\n")[0] || subject;
		const packets = identify(cwd, commit, title);
		const exactRaw = (rawByCommit.get(commit) ?? []).find((outcome) =>
			outcomePr(outcome) === pr && failedOutcome(outcome));
		const exact = selected.find((outcome) => outcome.tested_commit === commit && outcomePr(outcome) === pr &&
			claimsSatisfied(outcome) === true);
		const selectedOutcome = exactRaw ?? exact ?? outcomeFor(legacySelected, pr, packets);
		const classification = classify(pr, packets, selectedOutcome);
		const signature = selectedOutcome?.signed === false ? "unsigned" : selectedOutcome?.signed === true ? "signed" : null;
		rows.push({ pr, merged, commit, title, packets: packets.map((item) => item.id), signature,
			...(selectedOutcome?.lane === "careful" ? { labels: carefulLabels(selectedOutcome) } : {}), ...classification });
	}
	return {
		schema_version: 1,
		as_of: asOf,
		history: { ref, tip },
		records: { ref: recordsRef, tip: records.tip, ...(records.error ? { unavailable: records.error } : {}) },
		counts: { verified: rows.filter((row) => row.status === "verified").length, unsigned: rows.filter((row) => row.status === "verified" && row.signature === "unsigned").length, missing: rows.filter((row) => row.status === "missing").length, out_of_scope: rows.filter((row) => row.status === "out-of-scope").length },
		rows,
	};
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
	try {
		const opts = options(process.argv.slice(2));
		const result = report(path.resolve(opts.cwd), opts.ref, opts.records, opts.asOf, opts.limit);
		process.stdout.write(opts.json ? `${JSON.stringify(result, null, 2)}\n` : markdown(result));
	} catch (error) {
		process.stderr.write(`announcement-gate: ${error.message}\n`);
		process.exitCode = 1;
	}
}

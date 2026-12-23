import { gh } from "./tools.js";

export type PullRequestReceipt = {
	number: number;
	head: string;
	base: string;
};

export type Forge = {
	preflight?(input: { cwd: string }): Promise<void>;
	findPullRequests(input: {
		cwd: string;
		head: string;
		base: string;
	}): Promise<PullRequestReceipt[]>;
	createDraft(input: {
		cwd: string;
		head: string;
		base: string;
	}): Promise<PullRequestReceipt>;
	ready(input: { cwd: string; number: number }): Promise<void>;
	headForPullRequest(input: { cwd: string; number: number }): Promise<string>;
	detailsForPullRequest?(input: {
		cwd: string;
		number: number;
	}): Promise<{ title: string; body: string; files: string[] }>;
};

export const commandForge: Forge = {
	async preflight(input) {
		await gh(input.cwd, ["auth", "status"]);
		const repository = await gh(input.cwd, ["repo", "view", "--json", "viewerPermission"]);
		const permission = (JSON.parse(repository.stdout) as { viewerPermission?: string }).viewerPermission;
		if (!permission || !["ADMIN", "MAINTAIN", "WRITE"].includes(permission)) {
			throw new Error(`GitHub repository permission is ${permission ?? "unknown"}; pull request creation requires write access`);
		}
		await gh(input.cwd, ["pr", "list", "--state", "open", "--limit", "1", "--json", "number"]);
	},
	async findPullRequests(input) {
		const result = await gh(input.cwd, [
			"pr",
			"list",
			"--head",
			input.head,
			"--base",
			input.base,
			"--state",
			"open",
			"--limit",
			"10",
			"--json",
			"number,headRefName,baseRefName",
		]);
		const rows: unknown = JSON.parse(result.stdout);
		if (!Array.isArray(rows))
			throw new Error("Forge returned a non-array pull request list");
		return rows.flatMap((row) => {
			if (
				typeof row !== "object" ||
				row === null ||
				!("number" in row) ||
				typeof row.number !== "number" ||
				!("headRefName" in row) ||
				typeof row.headRefName !== "string" ||
				!("baseRefName" in row) ||
				typeof row.baseRefName !== "string"
			) {
				return [];
			}
			return [
				{
					number: row.number,
					head: row.headRefName,
					base: row.baseRefName,
				},
			];
		});
	},
	async createDraft(input) {
		const result = await gh(input.cwd, [
			"pr",
			"create",
			"--draft",
			"--base",
			input.base,
			"--head",
			input.head,
			"--fill",
		]);
		const match = /\/pull\/(\d+)/.exec(result.stdout);
		if (!match?.[1])
			throw new Error("Forge did not return the created pull request");
		return { number: Number(match[1]), head: input.head, base: input.base };
	},
	async ready(input) {
		await gh(input.cwd, ["pr", "ready", String(input.number)]);
	},
	async headForPullRequest(input) {
		const result = await gh(input.cwd, [
			"pr",
			"view",
			String(input.number),
			"--json",
			"headRefName",
			"--jq",
			".headRefName",
		]);
		return result.stdout.trim();
	},
	async detailsForPullRequest(input) {
		const result = await gh(input.cwd, [
			"pr",
			"view",
			String(input.number),
			"--json",
			"title,body,files",
		]);
		const value: unknown = JSON.parse(result.stdout);
		if (
			typeof value !== "object" ||
			value === null ||
			!("title" in value) ||
			typeof value.title !== "string" ||
			!("body" in value) ||
			typeof value.body !== "string" ||
			!("files" in value) ||
			!Array.isArray(value.files)
		) {
			throw new Error("Forge returned invalid pull request details");
		}
		return {
			title: value.title,
			body: value.body,
			files: value.files.flatMap((file) => {
				if (
					typeof file === "object" &&
					file !== null &&
					"path" in file &&
					typeof file.path === "string"
				) {
					return [file.path];
				}
				return [];
			}),
		};
	},
};

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function command(command, args, cwd, env = process.env) {
	const result = spawnSync(command, args, { cwd, env, encoding: "utf8", shell: false, windowsHide: true, timeout: 300_000 });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
	return result.stdout.trim();
}

function npmCli() {
	const choices = [process.env.npm_execpath, path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"), path.resolve(path.dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js")];
	const found = choices.find((item) => item && existsSync(item));
	if (!found) throw new Error("npm-cli.js not found");
	return found;
}

async function integrity(filename) {
	return `sha512-${createHash("sha512").update(await readFile(filename)).digest("base64")}`;
}

async function kitDigest(root, relative = "") {
	const files = [];
	async function visit(directory, prefix) {
		for (const entry of await readdir(directory, { withFileTypes: true })) {
			const name = prefix ? `${prefix}/${entry.name}` : entry.name;
			const filename = path.join(directory, entry.name);
			if (entry.isDirectory()) await visit(filename, name);
			else if (entry.isFile()) files.push({ name, contents: await readFile(filename) });
		}
	}
	await visit(path.join(root, ...relative.split("/").filter(Boolean)), relative);
	return createHash("sha256").update(files.sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name))).map((file) =>
		`${file.name}\0${createHash("sha256").update(file.contents.toString("utf8").replaceAll("\r\n", "\n").replaceAll("\r", "\n")).digest("hex")}`).join("\n")).digest("hex");
}

async function packageVersion(prefix) {
	const filename = path.join(installedRoot(prefix), "package.json");
	return JSON.parse(await readFile(filename, "utf8")).version;
}

function installedRoot(prefix) {
	const unix = path.join(prefix, "lib", "node_modules", "@vedprakash-m", "tenet");
	return existsSync(unix) ? unix : path.join(prefix, "node_modules", "@vedprakash-m", "tenet");
}

function cli(prefix, repo, args, env = process.env) {
	const filename = path.join(installedRoot(prefix), "dist", "cli.js");
	return JSON.parse(command(process.execPath, [filename, "--json", "--cwd", repo, ...args], repo, env));
}

async function project(root, name) {
	const repo = path.join(root, name);
	await mkdir(repo, { recursive: true });
	await writeFile(path.join(repo, "README.md"), `# ${name}\n`);
	command("git", ["init", "-b", "main", "--quiet"], repo);
	command("git", ["config", "user.name", "Upgrade Proof"], repo);
	command("git", ["config", "user.email", "upgrade@example.invalid"], repo);
	command("git", ["add", "."], repo);
	command("git", ["commit", "-qm", "initial"], repo);
	return repo;
}

async function main() {
	const args = process.argv.slice(2);
	const baseline = args[args.indexOf("--baseline") + 1];
	const candidate = args[args.indexOf("--candidate") + 1];
	if (!baseline || !candidate || args.indexOf("--baseline") < 0 || args.indexOf("--candidate") < 0) throw new Error("usage: upgrade-proof.mjs --baseline <0.3.0.tgz> --candidate <0.4.0.tgz>");
	const root = await mkdtemp(path.join(os.tmpdir(), "tenet-upgrade-proof-"));
	const prefix = path.join(root, "prefix");
	await mkdir(prefix);
	try {
		command(process.execPath, [npmCli(), "install", "--global", "--prefix", prefix, path.resolve(baseline), "--no-audit", "--no-fund"], root);
		if (await packageVersion(prefix) !== "0.3.0") throw new Error("baseline is not npm 0.3.0");
		const repositories = [];
		for (const vendor of [false, true]) {
			const repo = await project(root, vendor ? "vendored" : "plain");
			const result = cli(prefix, repo, ["init", "--yes", "--offline", ...(vendor ? ["--vendor"] : [])]);
			if (!result.ok) throw new Error(JSON.stringify(result.errors));
			command("git", ["add", "."], repo);
			command("git", ["commit", "-qm", "install 0.3.0"], repo);
			repositories.push({ repo, vendor });
		}
		command(process.execPath, [npmCli(), "install", "--global", "--prefix", prefix, path.resolve(candidate), "--no-audit", "--no-fund"], root);
		const version = await packageVersion(prefix);
		if (!/^0\.4\.0(?:[-+]|$)/.test(version)) throw new Error(`candidate must be 0.4.0, got ${version}`);
		const candidateIntegrity = await integrity(candidate);
		const candidateKit = await kitDigest(path.join(installedRoot(prefix), "kit"));
		for (const { repo, vendor } of repositories) {
			const result = cli(prefix, repo, ["upgrade"], { ...process.env, TENET_INSTALL_INTEGRITY: candidateIntegrity });
			if (!result.ok || result.result.from !== "0.3.0" || result.result.to !== version) throw new Error(JSON.stringify(result));
			const lock = JSON.parse(await readFile(path.join(repo, "tenet.lock"), "utf8"));
			if (lock.version !== version || lock.kit_sha256 !== candidateKit) throw new Error(`${path.basename(repo)} lock did not bind candidate kit`);
			if (vendor) {
				await access(path.join(repo, ".tenet", "kit", "TENET.md"));
				const manifest = JSON.parse(await readFile(path.join(repo, ".tenet", "manifest.json"), "utf8"));
				if (!manifest.created.some((item) => item.path.startsWith(".tenet/kit/"))) throw new Error("vendored kit is missing from manifest");
				if (await kitDigest(path.join(repo, ".tenet", "kit")) !== candidateKit) throw new Error("vendored kit did not upgrade to the candidate");
			} else if (existsSync(path.join(repo, ".tenet", "kit"))) {
				throw new Error("plain project unexpectedly gained a vendored kit");
			}
			const doctor = cli(prefix, repo, ["doctor"]);
			if (!doctor.ok) throw new Error(JSON.stringify(doctor.errors));
			console.log(`PASS upgrade 0.3.0 -> ${version}: ${vendor ? "vendored" : "plain"}`);
		}
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	}
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) await main();

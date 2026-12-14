import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const journeyPath = path.join(root, "docs", "quick-start", "new-project.md");
const startMarker = "<!-- tenet-quick-start:new-project -->";
const endMarker = "<!-- /tenet-quick-start:new-project -->";

export async function documentedNewProjectCommands(filename = journeyPath) {
  const text = await readFile(filename, "utf8");
  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) {
    throw new Error(`Cannot find the new-project journey markers in ${filename}.`);
  }
  const block = text.slice(start + startMarker.length, end);
  const fence = /~~~sh\r?\n([\s\S]*?)\r?\n~~~/m.exec(block);
  if (!fence?.[1]) throw new Error(`Cannot find the new-project shell commands in ${filename}.`);
  return fence[1].split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function candidateArgument(arguments_) {
  const index = arguments_.indexOf("--candidate");
  if (index < 0) {
    if (arguments_.length > 0) throw new Error(`Unknown arguments: ${arguments_.join(" ")}`);
    return null;
  }
  if (index === arguments_.length - 1) throw new Error("--candidate requires a path.");
  if (arguments_.filter((argument) => argument === "--candidate").length !== 1) {
    throw new Error("--candidate may be supplied only once.");
  }
  const extra = arguments_.filter((_, position) => position !== index && position !== index + 1);
  if (extra.length > 0) throw new Error(`Unknown arguments: ${extra.join(" ")}`);
  return path.resolve(arguments_[index + 1]);
}

function run(command, cwd, environment = process.env, capture = false) {
  process.stdout.write(`$ ${command}\n`);
  const child = spawnSync(command, {
    cwd,
    encoding: "utf8",
    env: environment,
    shell: true,
    stdio: capture ? "pipe" : "inherit",
    windowsHide: true,
  });
  if (capture) {
    process.stdout.write(child.stdout);
    process.stderr.write(child.stderr);
  }
  if (child.status !== 0) {
    throw new Error(`${command} exited with ${String(child.status ?? child.signal)}.`);
  }
  return child.stdout ?? "";
}

export function hasNoFindings(output) {
  return /^Check: 0 errors · 0 warnings · 0 advises\s*$/mu.test(output);
}

async function packedCandidate(destination) {
  if (destination.includes("\"")) throw new Error("The pack destination cannot contain a double quote.");
  const child = spawnSync(`npm pack --silent --pack-destination "${destination}"`, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
    shell: true,
    windowsHide: true,
  });
  if (child.status !== 0) throw new Error(`npm pack failed: ${child.stderr.trim()}`);
  const filename = child.stdout.trim().split(/\r?\n/).at(-1);
  if (!filename) throw new Error("npm pack did not report a tarball.");
  return path.join(destination, filename);
}

async function main() {
  const requestedCandidate = candidateArgument(process.argv.slice(2));
  const scratch = await mkdtemp(path.join(tmpdir(), "tenet-quick-start-"));
  try {
    const packDirectory = path.join(scratch, "pack");
    const project = path.join(scratch, "new-project");
    const prefix = path.join(scratch, "npm-prefix");
    await mkdir(packDirectory);
    await mkdir(project);
    await mkdir(prefix);
    const candidate = requestedCandidate ?? await packedCandidate(packDirectory);
    if (candidate.includes("\"")) throw new Error("The candidate path cannot contain a double quote.");
    const bytes = await readFile(candidate);
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
    const npmPrefixKey = Object.keys(process.env).find(
      (key) => key.toLowerCase() === "npm_config_prefix",
    ) ?? "npm_config_prefix";
    const globalBin = process.platform === "win32" ? prefix : path.join(prefix, "bin");
    const environment = {
      ...process.env,
      GIT_AUTHOR_NAME: "Quick Start Fixture",
      GIT_AUTHOR_EMAIL: "quick-start@example.invalid",
      GIT_COMMITTER_NAME: "Quick Start Fixture",
      GIT_COMMITTER_EMAIL: "quick-start@example.invalid",
      TENET_INSTALL_INTEGRITY: integrity,
      npm_config_audit: "false",
      npm_config_fund: "false",
      [npmPrefixKey]: prefix,
      [pathKey]: `${globalBin}${path.delimiter}${process.env[pathKey] ?? ""}`,
    };
    for (const documented of await documentedNewProjectCommands()) {
      const command = documented.startsWith("npm install --global ")
        ? `npm install --global "${candidate}"`
        : documented;
      const output = run(command, project, environment, documented === "tenet check");
      if (documented === "tenet check" && !hasNoFindings(output)) {
        throw new Error("The documented tenet check must produce no findings.");
      }
    }
    await readFile(path.join(project, "tenet", "intent.md"));
    process.stdout.write("New-project quick start passed with the packed candidate.\n");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

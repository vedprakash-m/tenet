import { readFile } from "node:fs/promises";
import { confine, writeAtomic } from "../core/fs.js";
import { jcs } from "../core/hash.js";
import { message } from "../core/messages.js";
import { fail } from "../core/output.js";
import { loadKit, loadPolicy } from "../policy/index.js";
import { hostDescriptors } from "./hosts.js";
import { decodeJson, manifestJson, pointerValue, replaceBlock, setJsonPointerBytes, sha256Bytes } from "./manifest.js";
import { preflight } from "./preflight.js";
import type { InstallManifest } from "./types.js";
import { agentsBlock, hostPointerBlock, managedManifest, mcpValue } from "./writes.js";

type BuildOptions = { cwd: string; check?: boolean };
type Capability = "instructions" | "skills" | "mcp" | "protected-write-refusal";
type Level = "enforced" | "declared" | "none";
type Planned = { path: string; before: string | null; after: string };
const manifestPath = ".tenet/manifest.json";

async function text(cwd: string, filename: string): Promise<string | null> {
  try { return await readFile(await confine(filename, cwd), "utf8"); }
  catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
}

function changed(path: string): never {
  const words = message("TN-KIT-EDITED", { path });
  throw fail("TN-KIT-EDITED", words.message, "Review " + path + " before running tenet upgrade --force.");
}

const bindingHosts = {
  agents: { block: "AGENTS.md", skillPrefix: ".agents/skills/", key: "" },
  claude: { block: "CLAUDE.md", skillPrefix: ".claude/skills/", key: ".mcp.json" },
  cursor: { block: "", skillPrefix: "", key: ".cursor/mcp.json" },
  copilot: { block: ".github/copilot-instructions.md", skillPrefix: "", key: "" },
  vscode: { block: "", skillPrefix: "", key: ".vscode/mcp.json" },
} as const;

const mcpPointer = new Map([
  [".mcp.json", "/mcpServers/tenet"], [".cursor/mcp.json", "/mcpServers/tenet"], [".vscode/mcp.json", "/servers/tenet"],
]);

function skillName(path: string): string | undefined {
  return /^(?:\.agents|\.claude)\/skills\/tenet-([a-z][a-z0-9-]*)\/SKILL\.md$/.exec(path)?.[1];
}

function expectUnedited(source: string | null, target: string, known: string | undefined, path: string) {
  if (source !== null && source !== target && sha256Bytes(source) !== known) changed(path);
}

// Depends on unapproved #151 D11. Managed entries, rather than host detection, bound all writes.
export async function buildAgentsMd({ cwd, check }: BuildOptions) {
  const manifest = await managedManifest(cwd);
  if (!manifest) throw fail("TN-SCHEMA", "Install manifest is missing.", "Run tenet init to create managed bindings.");
  const policy = await loadPolicy({ cwd });
  const { path: kitPath } = await loadKit(policy);
  const next = structuredClone(manifest);
  const files: Planned[] = [];
  const collisions = new Set<string>();
  const known = new Map(manifest.created.map(({ path, sha256 }) => [path, sha256]));
  const installedHosts = Object.entries(bindingHosts).filter(([, host]) =>
    manifest.blocks.some((entry) => host.block && entry.path === host.block) ||
    manifest.keys.some((entry) => host.key && entry.path === host.key && entry.pointer === mcpPointer.get(host.key)) ||
    manifest.created.some((entry) => host.skillPrefix && entry.path.startsWith(host.skillPrefix) && skillName(entry.path)));

  for (const [host] of installedHosts) {
    const planned = await hostDescriptors.find(({ id }) => id === host)?.planWrites({ cwd, platform: process.platform });
    if (!planned) continue;
    for (const path of [...planned.created, ...planned.blocks.map((entry) => entry.path), ...planned.keys.map((entry) => entry.path)]) {
      if (!known.has(path) && !manifest.blocks.some((entry) => entry.path === path) &&
          !manifest.keys.some((entry) => entry.path === path) && await text(cwd, path) !== null) collisions.add(path);
    }
  }
  const bindings = new Set<string>(Object.values(bindingHosts).flatMap((host) => host.block ? [host.block] : []));
  for (const block of next.blocks) {
    if (block.kind !== "markdown" || !bindings.has(block.path)) continue;
    const source = await text(cwd, block.path);
    if (source && (!source.includes(block.marker) || !source.includes("<!-- tenet:end -->"))) changed(block.path);
    const content = block.path === "AGENTS.md"
      ? await agentsBlock(kitPath, manifest.version, (await preflight({ cwd })).facts.runner)
      : hostPointerBlock(manifest.version);
    const target = replaceBlock(source ?? "", "markdown", content).content;
    expectUnedited(source, target, known.get(block.path), block.path);
    files.push({ path: block.path, before: source, after: target });
    const owned = next.created.find((entry) => entry.path === block.path);
    if (owned) owned.sha256 = sha256Bytes(target);
  }
  for (const entry of next.created) {
    const skill = skillName(entry.path);
    if (!skill) continue;
    const source = await text(cwd, entry.path);
    const fromKit = await text(kitPath, "skills/" + skill + "/SKILL.md");
    if (fromKit === null) throw fail("TN-KIT-MISSING", "Managed kit skill " + skill + " is missing.", "Restore the pinned kit.");
    const target = fromKit.replace(/\r\n/g, "\n").replace(/\n+$/, "") + "\n";
    expectUnedited(source, target, entry.sha256, entry.path);
    files.push({ path: entry.path, before: source, after: target });
    entry.sha256 = sha256Bytes(target);
  }
  for (const key of next.keys) {
    if (key.pointer !== mcpPointer.get(key.path)) continue;
    const source = await text(cwd, key.path);
    const root = source === null ? {} : decodeJson(source);
    const actual = pointerValue(root, key.pointer);
    const target = mcpValue(manifest.version, "@vedprakash-m/tenet", false);
    if (actual !== undefined && jcs(actual) === jcs(target)) {
      files.push({ path: key.path, before: source, after: source ?? "{}\n" });
    } else {
      if (source !== null && (actual === undefined || jcs(actual) !== jcs(key.installed))) changed(key.path);
      files.push({ path: key.path, before: source, after: setJsonPointerBytes(source ?? "{}\n", key.pointer, target) });
    }
    key.installed = target;
  }
  return applyBindings(cwd, check === true, files, next, [...collisions].sort(), installedHosts.map(([host]) => host));
}

async function applyBindings(cwd: string, check: boolean, plans: Planned[], manifest: InstallManifest, collisions: string[], hosts: string[]) {
  const actual = await text(cwd, manifestPath);
  const updated = manifestJson(manifest);
  const modified = plans.filter((entry) => entry.before !== entry.after);
  const unchanged = plans.filter((entry) => entry.before === entry.after).map((entry) => entry.path).sort();
  const changes = [...modified, ...(actual === updated ? [] : [{ path: manifestPath, before: actual, after: updated }])];
  if (!check) {
    for (const item of changes) {
      if (await text(cwd, item.path) !== item.before) changed(item.path);
    }
    for (const item of changes) await writeAtomic(await confine(item.path, cwd), item.after);
  }
  const capabilities = hosts.sort().flatMap((host) => {
    const binding = bindingHosts[host as keyof typeof bindingHosts];
    const levels: Record<Capability, Level> = {
      instructions: binding.block && manifest.blocks.some(({ path }) => path === binding.block) ? "declared" : "none",
      skills: binding.skillPrefix && manifest.created.some(({ path }) => path.startsWith(binding.skillPrefix) && skillName(path)) ? "declared" : "none",
      mcp: binding.key && manifest.keys.some(({ path, pointer }) => path === binding.key && pointer === mcpPointer.get(path)) ? "declared" : "none",
      "protected-write-refusal": "none",
    };
    return Object.entries(levels).map(([capability, level]) => ({ host, capability, level }));
  });
  return { result: { wrote: check ? [] : changes.map(({ path }) => path).sort(), unchanged, collisions, capabilities },
    exitCode: check && (changes.length > 0 || collisions.length > 0) ? 1 : 0 };
}

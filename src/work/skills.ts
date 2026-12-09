import { confine } from "../core/fs.js";
import { sha256 } from "../core/hash.js";
import { loadKit, loadPolicy } from "../policy/index.js";
import { objectValue } from "../views/next.js";
import { refuseWork } from "./diagnostics.js";
import { directoryEntries, readOptional, type WorkContext } from "./store.js";

async function readSkills(root: string, folder: string) {
  const entries = await directoryEntries(root, folder);
  const skills = new Map<string, { path: string; digest: string }>();
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[a-z][a-z0-9-]*$/.test(entry.name)) continue;
    const path = folder + "/" + entry.name + "/SKILL.md";
    const bytes = await readOptional(root, path);
    if (bytes) skills.set(entry.name, { path, digest: "sha256:" + sha256(bytes) });
  }
  return skills;
}

// Depends on unapproved #151 D11. Overrides are listed with the kit digest. This read has no dispatch effect.
export async function skillList(context: WorkContext & { host?: string }) {
  const { cwd, host } = context;
  if (host && !["agents", "claude", "copilot", "cursor", "vscode"].includes(host)) return refuseWork("TN-USAGE-WORK");
  const kit = await loadKit(await loadPolicy({ cwd }));
  const shipped = await readSkills(kit.path, "skills");
  const project = await readSkills(cwd, ".tenet/skills");
  const permitted = host ? await installedSkills(cwd, host) : null;
  const names = [...new Set([...shipped.keys(), ...project.keys()])].sort().filter((name) => !permitted || permitted.has(name));
  return { result: { skills: names.flatMap((name) => {
    const original = shipped.get(name);
    const local = project.get(name);
    return [
      ...(original ? [{ name, source: "kit", ...original, overrides: null }] : []),
      ...(local ? [{ name, source: "project", ...local, overrides: original?.digest ?? null }] : []),
    ];
  }) } };
}

async function installedSkills(cwd: string, host: string): Promise<Set<string>> {
  const result = new Set<string>();
  const prefix = host === "agents" ? ".agents/" : host === "claude" ? ".claude/" : null;
  if (!prefix) return result;
  const bytes = await readOptional(cwd, ".tenet/manifest.json");
  if (!bytes) return result;
  const manifest = objectValue(JSON.parse(bytes.toString("utf8")));
  for (const item of Array.isArray(manifest.created) ? manifest.created : []) {
    const { path } = objectValue(item);
    if (typeof path !== "string" || !path.startsWith(prefix)) continue;
    const skill = /^skills\/tenet-([a-z][a-z0-9-]*)\/SKILL\.md$/.exec(path.slice(prefix.length))?.[1];
    if (skill) {
      await confine(path, cwd);
      result.add(skill);
    }
  }
  return result;
}

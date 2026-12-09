import { mkdir, rename, rm, unlink } from "node:fs/promises";
import { stringify } from "yaml";
import { confine, writeAtomic } from "../core/fs.js";
import { git } from "../core/git.js";
import { ulid } from "../core/hash.js";
import { fail } from "../core/output.js";
import { validate } from "../core/schema.js";
import { readYaml } from "../core/yaml.js";
import { loadKit, loadPolicy } from "../policy/index.js";
import type { Work } from "../types/generated.js";
import { gitRead, objectValue, packetAlias, pinnedWork } from "../views/next.js";
import { refuseWork, staleWork, workFinding } from "./diagnostics.js";
import {
  directoryEntries, localActor, makeEvent, nowStamp, readOptional, withWorkLock, writeJson, type WorkContext,
} from "./store.js";

export type NewOptions = WorkContext & {
  title: string; type: string; workType: string; lane?: string; base?: string; parent?: string;
};

type Intent = {
  ulid: string; alias: string; slug: string; title: string; type: string; work_type: string;
  lane: Work["lane"]; base: string; base_commit: string; branch: string;
};

const intentFolder = ".tenet/runs/new";
const initialAction = { who: "person", action: "advance", command: null } as const;

async function baseBranch(cwd: string, branch: string) {
  if (branch.startsWith("-") || !await gitRead(cwd, ["check-ref-format", "--branch", branch])) return null;
  return await gitRead(cwd, ["rev-parse", "--verify", "refs/heads/" + branch + "^{commit}"])
    ?? await gitRead(cwd, ["rev-parse", "--verify", "refs/remotes/" + branch + "^{commit}"]);
}

async function creationIntent(context: NewOptions, records: string, prefix: string, base: string): Promise<{ intent: Intent; retry: boolean }> {
  for (const entry of await directoryEntries(context.cwd, intentFolder)) {
    if (!entry.isFile() || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}\.json$/.test(entry.name)) continue;
    const path = intentFolder + "/" + entry.name;
    const bytes = await readOptional(context.cwd, path);
    if (!bytes) continue;
    const row = objectValue(JSON.parse(bytes.toString("utf8")));
    if (row.title !== context.title || row.type !== context.type || row.work_type !== context.workType || row.base !== base) continue;
    if (!packetAlias.test(String(row.alias)) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(row.slug)) ||
        typeof row.base_commit !== "string" || !/^[a-f0-9]{40,64}$/.test(row.base_commit) ||
        row.ulid + ".json" !== entry.name || row.branch !== "tenet/" + row.alias + "-" + row.slug) {
      throw fail("TN-SCHEMA", "Invalid work creation intent.", "Inspect the local creation intent before retrying.");
    }
    return { intent: row as Intent, retry: true };
  }
  const listed = await directoryEntries(context.cwd, records + "/packets");
  const recorded = await gitRead(context.cwd, ["ls-tree", "--name-only", "-z", "refs/tenet/records:works"]);
  const occupied = new Set([...listed.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
    ...(recorded ?? "").split("\0")].map((folder) => folder.match(/^CP-\d{4}(?=$|-)/)?.[0]));
  let alias: string | undefined;
  for (let index = 1; index <= 9999; index++) {
    const candidate = prefix + "-" + String(index).padStart(4, "0");
    if (!occupied.has(candidate)) { alias = candidate; break; }
  }
  if (!alias || !packetAlias.test(alias)) throw fail("TN-SCHEMA", "No numbered alias is representable in the work and event schemas.",
    "Use the current CP prefix and resolve alias exhaustion before creating work.");
  const slug = context.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-$/, "");
  if (!slug) return refuseWork("TN-USAGE-WORK");
  const commit = await baseBranch(context.cwd, base);
  if (!commit) return refuseWork("TN-USAGE-WORK");
  return { retry: false, intent: { ulid: ulid(context.now), alias, slug, title: context.title, type: context.type,
    work_type: context.workType, lane: (context.lane ?? null) as Work["lane"], base, base_commit: commit,
    branch: "tenet/" + alias + "-" + slug } };
}

// Depends on unapproved #151 D5. The intent precedes switching branches and staging precedes publication.
export async function workNew(context: NewOptions) {
  if (!context.title.trim() || !context.type || !context.workType || context.lane && !["quick", "careful", "deep"].includes(context.lane)) {
    return refuseWork("TN-USAGE-WORK");
  }
  const { cwd } = context;
  const policy = await loadPolicy({ cwd });
  const kit = await loadKit(policy);
  const pack = objectValue(await readYaml(await confine("packs/minimal/pack.yaml", kit.path)));
  if (!Array.isArray(pack.work_types) || !pack.work_types.includes(context.workType)) return refuseWork("TN-USAGE-WORK");
  if (context.lane === "quick") {
    if (!validate("work", { schema_version: 1, alias: "CP-0001", ulid: "00000000000000000000000000",
      title: context.title, type: context.type, work_type: context.workType, created: nowStamp(context), lane: "quick" }).ok) {
      return refuseWork("TN-USAGE-WORK");
    }
    return { result: { work: null, events: [], next: { who: "person", action: "open-pull-request", command: null }, branch: null } };
  }
  const base = context.base ?? await gitRead(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (!base || base.startsWith("-")) return refuseWork("TN-USAGE-WORK");
  const parent = context.parent ? await pinnedWork(cwd, context.parent, nowStamp(context)) : null;
  if (context.parent && !parent) return refuseWork("TN-USAGE-WORK");
  const actor = await localActor(cwd);
  return withWorkLock(cwd, "new", async () => {
    const { intent, retry } = await creationIntent(context, policy.paths.records, "CP", base);
    const identity = { schema_version: 1, alias: intent.alias, ulid: intent.ulid, title: intent.title,
      type: intent.type, work_type: intent.work_type, created: nowStamp(context), lane: intent.lane,
      ...(parent ? { parent_campaign: parent.work.alias } : {}) };
    if (!validate("work", identity).ok) return refuseWork("TN-USAGE-WORK");
    const packet = policy.paths.records + "/packets/" + intent.alias + "-" + intent.slug;
    const intentFile = intentFolder + "/" + intent.ulid + ".json";
    const branchHead = await gitRead(cwd, ["rev-parse", "--verify", "refs/heads/" + intent.branch + "^{commit}"]);
    if (branchHead && retry) {
      const stored = await gitRead(cwd, ["show", branchHead + ":" + packet + "/packet.yaml"]);
      if (stored) {
        const eventData = await gitRead(cwd, ["show", branchHead + ":" + packet + "/events/" + intent.ulid + ".json"]);
        if (eventData && objectValue(JSON.parse(eventData)).work === intent.alias) {
          await unlink(await confine(intentFile, cwd));
          return { result: { work: { alias: intent.alias, id: intent.ulid, station: "intake", status: "active",
            lane: intent.lane ?? null, endpoint: null }, events: [], next: initialAction, branch: intent.branch },
            findings: [workFinding("TN-WORK-DUPLICATE", { event: intent.ulid })] };
        }
      }
    }
    if (branchHead && (!retry || branchHead !== intent.base_commit)) {
      return refuseWork("TN-WORK-EXISTS", { branch: intent.branch, alias: intent.alias });
    }
    const dirty = (await git(["status", "--porcelain=v1", "--untracked-files=all"], { cwd })).trim();
    if (dirty) return staleWork("Working tree", "clean", dirty, "work creation");
    if (!retry) await writeJson(cwd, intentFile, intent);
    if (branchHead) await git(["switch", intent.branch], { cwd });
    else await git(["switch", "-c", intent.branch, intent.base_commit], { cwd });

    const staging = policy.paths.records + "/packets/.staging-" + intent.ulid;
    const stagingPath = await confine(staging, cwd);
    await mkdir(await confine(policy.paths.records + "/packets", cwd), { recursive: true });
    await mkdir(stagingPath);
    try {
      await writeAtomic(await confine(staging + "/packet.yaml", cwd), stringify(identity));
      await writeAtomic(await confine(staging + "/definition.md", cwd), "---\npacket: " + intent.alias +
        "\nversion: 0\n---\n# Definition\n\n" + JSON.stringify(intent.title) + "\n");
      await writeAtomic(await confine(staging + "/tasks.yaml", cwd), "tasks: []\n");
      await writeAtomic(await confine(staging + "/log.md", cwd), "# Work log\n");
      const creation = makeEvent(context, intent.alias, [], actor, "work.created", {
        ...identity, station: "intake", status: "active",
      });
      creation.id = intent.ulid;
      await writeJson(cwd, staging + "/events/" + creation.id + ".json", creation);
      await rename(stagingPath, await confine(packet, cwd));
    } catch (error) {
      await rm(stagingPath, { recursive: true, force: true });
      throw error;
    }
    await unlink(await confine(intentFile, cwd));
    return { result: { work: { alias: intent.alias, id: intent.ulid, station: "intake", status: "active",
      lane: intent.lane ?? null, endpoint: null }, events: [intent.ulid], next: initialAction, branch: intent.branch } };
  });
}

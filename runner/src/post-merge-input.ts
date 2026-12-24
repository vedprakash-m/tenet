import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { verifyReceipt } from "@vedprakash-m/tenet";
import { runTool } from "./tools.js";
import type { PostMergeInput } from "./post-merge.js";

const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const text = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value : undefined;
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
const hash = (value: string | Buffer) => "sha256:" + createHash("sha256").update(value).digest("hex");

export function recordsPath(policy: Record<string, unknown>): string {
  const value = text(record(policy.paths).records) ?? "tenet";
  if (value !== "." && (path.isAbsolute(value) || value.split(/[\\/]/).some((part) => !part || part === "." || part === ".."))) {
    throw new Error("The target records path is invalid.");
  }
  return value.replaceAll("\\", "/").replace(/\/+$/, "");
}

async function git(cwd: string, args: string[], network = false): Promise<string | undefined> {
  const result = await runTool({ command: "git", args, cwd, allowFailure: true,
    env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" } });
  if (result.code !== 0) {
    if (network) return undefined;
    return undefined;
  }
  return result.stdout.trimEnd();
}

async function blob(cwd: string, ref: string, filename: string): Promise<string | undefined> {
  if (!revision.test(ref)) return undefined;
  return git(cwd, ["show", `${ref}:${filename}`]);
}

async function json(cwd: string, ref: string, filename: string): Promise<Record<string, unknown> | undefined> {
  const raw = await blob(cwd, ref, filename);
  if (raw === undefined) return undefined;
  try { return record(JSON.parse(raw)); } catch { return undefined; }
}

async function names(cwd: string, ref: string, prefix: string): Promise<string[]> {
  const raw = await git(cwd, ["ls-tree", "-r", "--name-only", "-z", ref, "--", prefix]);
  return (raw ?? "").split("\0").filter(Boolean).slice(0, 2000);
}

async function fetchRecords(cwd: string): Promise<void> {
  if (!(await git(cwd, ["remote", "get-url", "origin"]))) return;
  await git(cwd, ["fetch", "--no-tags", "--no-write-fetch-head", "origin", "refs/tenet/records:refs/tenet/records"], true);
}

function repository(remote: string | undefined): string {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const match = remote?.match(/[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/);
  return match?.[1] ?? "";
}

async function defaultBranch(cwd: string): Promise<string> {
  const ref = (await git(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]))?.replace(/^origin\//, "");
  if (ref) return ref;
  const configured = await git(cwd, ["config", "--get", "init.defaultBranch"]);
  if (configured && (await git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${configured}`])) !== undefined) return configured;
  for (const candidate of ["main", "master"]) {
    if ((await git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`])) !== undefined) return candidate;
  }
  return (await git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"])) ?? "";
}

async function readPolicy(cwd: string, commit: string): Promise<Record<string, unknown>> {
  const raw = await blob(cwd, commit, "tenet.yaml");
  if (raw === undefined) return {};
  const core = createRequire(import.meta.url);
  const sdk = core.resolve("@vedprakash-m/tenet");
  const coreRequire = createRequire(sdk);
  const yaml = coreRequire("yaml") as { parse: (value: string) => unknown };
  return record(yaml.parse(raw));
}

function scope(value: unknown, areas: Record<string, unknown>): { paths?: string[]; area?: { name: string; dependencyPaths?: string[] } } {
  const selector = record(value);
  const paths = strings(selector.paths);
  const names = strings(selector.areas);
  if (paths.length) return { paths };
  const name = names[0];
  if (!name) return {};
  const area = record(areas[name]);
  const dependencyPaths = strings(area.dependencies ?? area["x-dependencies"]);
  return { area: { name, ...(dependencyPaths.length ? { dependencyPaths } : {}) } };
}

async function workEvents(cwd: string, commit: string, records: string | undefined, work: string, recordsPath: string): Promise<Array<{ event: Record<string, unknown>; merged: boolean }>> {
  const events: Array<{ event: Record<string, unknown>; merged: boolean }> = [];
  if (records && /^pr-[1-9]\d*$/.test(work)) {
    for (const name of await names(cwd, records, `works/${work}/events/`)) {
      const event = await json(cwd, records, name);
      if (event) events.push({ event, merged: false });
    }
  }
  if (/^CP-[0-9A-HJKMNP-TV-Z]{4,52}$/.test(work)) {
    const root = recordsPath === "." ? "packets" : `${recordsPath}/packets`;
    const folders = (await git(cwd, ["ls-tree", "-d", "--name-only", `${commit}:${root}`]))?.split(/\r?\n/) ?? [];
    const folder = folders.find((entry) => entry.startsWith(work + "-"));
    if (folder) for (const name of await names(cwd, commit, `${root}/${folder}/events/`)) {
      const event = await json(cwd, commit, name);
      if (event) events.push({ event, merged: true });
    }
  }
  if (records) for (const name of await names(cwd, records, `promises/${work}/observations/`)) {
    const event = await json(cwd, records, name);
    if (event) events.push({ event: { type: "evidence.recorded", data: { ...event, kind: "x-promise-observation",
      "x-kind": event.kind } }, merged: true });
  }
  return events.sort((left, right) => String(left.event.time ?? "").localeCompare(String(right.event.time ?? "")) ||
    String(left.event.id ?? "").localeCompare(String(right.event.id ?? "")));
}

async function proof(cwd: string, records: string | undefined, work: string, evaluation: string): Promise<Record<string, unknown> | undefined> {
  if (!records || !/^[A-Za-z0-9-]+$/.test(work) || !/^[A-Za-z0-9-]+$/.test(evaluation)) return undefined;
  const found: Record<string, unknown>[] = [];
  for (const name of await names(cwd, records, `proof/${work}/${evaluation}/`)) {
    if (!name.endsWith(".json")) continue;
    const item = await json(cwd, records, name);
    if (item?.evaluation_id === evaluation) found.push(item);
  }
  const commits = new Set(found.map((entry) => text(record(entry.tested).commit)).filter(Boolean));
  return commits.size === 1 ? found[0] : undefined;
}

export async function loadPostMergeInput(cwd: string, commit: string, at: string): Promise<PostMergeInput> {
  const remote = await git(cwd, ["remote", "get-url", "origin"]);
  const repo = repository(remote);
  const branch = await defaultBranch(cwd);
  const parents = (await git(cwd, ["rev-list", "--parents", "-n", "1", commit]))?.split(/\s+/) ?? [];
  const firstParent = parents[1] ?? "";
  const base: PostMergeInput = { repository: repo, defaultBranch: branch, commit, firstParent, at, work: [],
    changes: {}, evidence: [], receipts: [] };
  if (!firstParent || !revision.test(firstParent)) return { ...base, history: "parent-missing" };
  if ((await git(cwd, ["cat-file", "-e", `${firstParent}^{commit}`])) === undefined) return { ...base, history: "parent-missing" };
  if (branch) {
    const local = (await git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])) !== undefined;
    const ref = local ? `refs/heads/${branch}` : `refs/remotes/origin/${branch}`;
    const firstParents = (await git(cwd, ["rev-list", "--first-parent", ref]))?.split(/\r?\n/) ?? [];
    if (!firstParents.includes(commit)) return { ...base, history: "not-first-parent" };
  }
  const changed = (await git(cwd, ["diff", "--name-only", "--no-renames", "-z", firstParent, commit])) ?? "";
  base.changes.paths = changed.split("\0").filter(Boolean);
  const policyRaw = await blob(cwd, firstParent, "tenet.yaml");
  if (policyRaw !== undefined) base.policyRevision = hash(policyRaw);
  const policy = await readPolicy(cwd, firstParent);
  let recordRoot = recordsPath(policy);
  let areas = record(policy.areas);
  if (Object.keys(areas).length) {
    const core = createRequire(import.meta.url);
    const sdk = core.resolve("@vedprakash-m/tenet");
    const matcher = createRequire(sdk)("picomatch") as (pattern: string, options: { dot: boolean }) => (value: string) => boolean;
    base.changes.areas = Object.entries(areas).filter(([, value]) => strings(record(value).paths)
      .some((pattern) => base.changes.paths?.some((filename) => matcher(pattern, { dot: true })(filename)))).map(([name]) => name);
  }
  await fetchRecords(cwd);
  const records = (await git(cwd, ["rev-parse", "--verify", "--quiet", "refs/tenet/records^{commit}"]))?.trim();
  const evidenceRef = (await git(cwd, ["rev-parse", "--verify", "--quiet", "refs/tenet/evidence^{commit}"]))?.trim();
  const keyPath = process.env.TENET_POST_MERGE_PUBLIC_KEY;
  if (!records || !evidenceRef || !keyPath) return base;
  const signed = await json(cwd, evidenceRef, `${commit}/work-integrated.json`);
  if (!signed) return base;
  const receipt = record(signed.receipt);
  const envelope = record(signed.envelope);
  const data = record(receipt.data);
  const keyId = text(envelope.key_id), signature = text(envelope.signature), storePath = text(envelope.store_path);
  const evaluation = text(data.evaluation_id);
  if (envelope.algorithm !== "ed25519" || !keyId || !signature || !storePath || !evaluation) return base;
  const key = await readFile(keyPath);
  const verified = verifyReceipt({ receipt, envelope: { algorithm: "ed25519", key_id: keyId,
    signature, store_path: storePath }, key: { algorithm: "ed25519", public_key: key,
    ...(process.env.TENET_POST_MERGE_KEY_ID ? { key_id: process.env.TENET_POST_MERGE_KEY_ID } : {}) } });
  if (!verified.valid || receipt.type !== "work.integrated" || receipt.id !== "work-integrated" || receipt.subject !== commit ||
      data.repository !== repo || data.default_branch !== branch || data.integration_commit !== commit ||
      data.first_parent_commit !== firstParent || data.evidence_store_path !== `refs/tenet/evidence/${commit}/work-integrated.json`) return base;
  const index = await json(cwd, records, `health/integrations/${commit}.json`);
  if (index && Array.isArray(index.conflicts) && index.conflicts.length) return base;
  const workIds = strings(data.work_ids);
  const proofs = (await Promise.all(workIds.map((work) => proof(cwd, records, work, evaluation))))
    .flatMap((entry) => entry ? [entry] : []);
  const tested = new Set(proofs.map((entry) => text(record(entry.tested).commit)).filter(Boolean));
  if (tested.size !== 1) return base;
  const [testedCommit] = [...tested];
  if (!testedCommit) return base;
  const testedTree = (await git(cwd, ["rev-parse", "--verify", `${testedCommit}^{tree}`]))?.trim();
  const integrationTree = (await git(cwd, ["rev-parse", "--verify", `${commit}^{tree}`]))?.trim();
  const target = text(record(proofs[0]?.tested).base) ?? firstParent;
  const targetPolicy = await blob(cwd, target, "tenet.yaml");
  if (targetPolicy !== undefined) base.policyRevision = hash(targetPolicy);
  else if (target !== firstParent) delete base.policyRevision;
  if (target !== firstParent) {
    const targetConfig = await readPolicy(cwd, target);
    areas = record(targetConfig.areas);
    recordRoot = recordsPath(targetConfig);
    if (Object.keys(areas).length) {
      const core = createRequire(import.meta.url);
      const sdk = core.resolve("@vedprakash-m/tenet");
      const matcher = createRequire(sdk)("picomatch") as (pattern: string, options: { dot: boolean }) => (value: string) => boolean;
      base.changes.areas = Object.entries(areas).filter(([, value]) => strings(record(value).paths)
        .some((pattern) => base.changes.paths?.some((filename) => matcher(pattern, { dot: true })(filename)))).map(([name]) => name);
    } else delete base.changes.areas;
  }
  base.integration = { commit, firstParent, work: workIds, testedCommit, source: "signed", repository: repo,
    defaultBranch: branch, evaluationId: evaluation, trusted: true,
    ...(testedCommit !== commit && testedTree && testedTree === integrationTree ? { subjectRelation: "same-tree" as const } : {}),
    ...(testedTree ? { testedTree } : {}), ...(integrationTree ? { integrationTree } : {}) };
  const verifier = process.env.TENET_POST_MERGE_ACTOR ?? (await git(cwd, ["config", "user.name"]))?.trim();
  for (const work of workIds) {
    let entries = await workEvents(cwd, commit, records, work, recordRoot);
    const packet = /^pr-[1-9]\d*$/.test(work) ? entries.flatMap(({ event }) => {
      const data = record(event.data);
      const careful = record(data["x-careful"]);
      const id = text(careful.packet ?? data.packet);
      return id && /^CP-[0-9A-HJKMNP-TV-Z]{4,52}$/.test(id) ? [id] : [];
    })[0] : undefined;
    if (packet) entries = [...entries, ...await workEvents(cwd, commit, records, packet, recordRoot)];
    const claims = new Map<string, Record<string, unknown>>();
    const promises = new Map<string, Record<string, unknown>>();
    let builder: string | undefined;
    let definition: { path: string; digest: string } | undefined;
    if (/^CP-[0-9A-HJKMNP-TV-Z]{4,52}$/.test(packet ?? work)) {
      const root = recordRoot === "." ? "packets" : `${recordRoot}/packets`;
      const folders = (await git(cwd, ["ls-tree", "-d", "--name-only", `${commit}:${root}`]))?.split(/\r?\n/) ?? [];
      const folder = folders.find((entry) => entry.startsWith((packet ?? work) + "-"));
      if (folder) {
        const filename = `${root}/${folder}/definition.md`;
        const raw = await blob(cwd, commit, filename);
        if (raw !== undefined) definition = { path: filename, digest: hash(raw) };
      }
    }
    for (const { event, merged } of entries) {
      const data = record(event.data);
      if (event.type === "claim.stated") {
        const claim = record(data.claim);
        if (text(claim.id)) claims.set(claim.id as string, claim);
      }
      if (event.type === "work.closed") for (const item of Array.isArray(data["x-continuing-promises"]) ? data["x-continuing-promises"] : []) {
        const promise = record(item);
        if (text(promise.id)) promises.set(promise.id as string, promise);
      }
      if (event.type === "evidence.recorded" && data.kind === "careful-result" && data.role === "builder") builder = text(data.actor);
      if (event.type === "evidence.recorded" && data.kind === "x-promise-observation") {
        const id = text(data.id) ?? text(event.id);
        const promiseId = text(data.promiseId ?? data.promise_id ?? data.promise);
        if (id && promiseId) base.evidence.push({ id, work, promiseId, merged, ...(text(data.source) ? { source: text(data.source) } : {}),
          ...(text(data.observedAt ?? data.observed_at) ? { observedAt: text(data.observedAt ?? data.observed_at) } : {}),
          ...(text(data["x-kind"] ?? data.observation ?? data.kind) ? { kind: text(data["x-kind"] ?? data.observation ?? data.kind) } : {}),
          ...(text(data.scope) ? { scope: text(data.scope) } : {}), data });
      }
      if (event.type === "evidence.recorded" && (text(data.claim) || strings(data.claims).length)) {
        const id = text(data.id) ?? text(event.id);
        const namedClaim = text(data.claim);
        const claims = namedClaim ? [namedClaim] : strings(data.claims);
        for (const claim of claims) if (id) base.evidence.push({ id, work, claimId: claim, merged,
          ...(text(data.subject) ? { subject: text(data.subject) } : {}), ...(text(data.source) ? { source: text(data.source) } : {}),
          ...(text(data.scope) ? { scope: text(data.scope) } : {}), data });
      }
    }
    base.work.push({ id: work, ...(packet ? { packet } : {}), ...(builder ? { builder } : {}), ...(verifier ? { verifier } : {}), ...(definition ? { definition } : {}),
      claims: [...claims.values()].flatMap((claim) => {
        const id = text(claim.id), kind = text(claim.class);
        return id && kind ? [{ ...claim, id, class: kind }] : [];
      }),
      promises: [...promises.values()].flatMap((promise) => {
        const id = text(promise.id);
        return id ? [{ id, scope: scope(promise.selector, areas), provingCases: strings(promise.proving_cases),
          ...(text(promise.owner) ? { owner: text(promise.owner) } : {}),
          ...(text(promise.promoted_at) ? { promotedAt: text(promise.promoted_at) } : {}),
          ...(text(promise.claim_id) ? { claimId: text(promise.claim_id) } : {}) }] : [];
      }) });
  }
  return base;
}

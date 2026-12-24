import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { writeRefFiles } from "../../dist/core/git.js";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { validate } from "../../dist/core/schema.js";
import { signReceipt } from "../../dist/core/sign.js";
import { readinessReport, readinessText } from "../../dist/install/readiness.js";
import { tmpRepo, type TemporaryRepository } from "../helpers/tmpRepo.ts";

const cli = path.resolve("dist/cli.js");
const asOf = new Date("2026-12-24T12:00:00Z");
const pair = () => generateKeyPairSync("ed25519", {
  privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" },
});
const signer = pair();
const key = { public_key: signer.publicKey };
const sha = (value: string) => "sha256:" + sha256(value);

const check = { run: "node --test", report: "none" };
const checksDigest = sha(jcs({ test: check }));
const environment = sha("environment one");

function policyText(extra = "", limit = 1000, optIn = true) {
  return `standard: "0.1.0"
level: observe
rules: {protected-surfaces: enforce}
owners:
  - {id: ana, name: Ana, roles: [owner], keys: [], forge_accounts: [ana]}
areas:
  core: {paths: ["src/**"], owners: [ana]}
checks:
  test: {run: node --test, report: none}
${optIn ? `readiness:\n  areas:\n    core: {checks: {test: {max_duration_ms: ${limit}}}}\n` : ""}${extra}`;
}

type Project = TemporaryRepository & { head: string; policy: string };

async function project(t: { after: (hook: () => Promise<void>) => void }, policy = policyText()): Promise<Project> {
  const repo = await tmpRepo("evidence");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", policy);
  repo.git(["add", "tenet.yaml"]);
  repo.git(["commit", "-qm", "policy"]);
  repo.git(["remote", "add", "origin", "https://github.com/acme/app.git"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["update-ref", "refs/remotes/origin/main", head]);
  return Object.assign(repo, { head, policy });
}

type Run = {
  id: string; hoursAgo?: number; duration?: number | null; outcome?: string; reproduced?: boolean; checks?: unknown[];
  payload?: Record<string, unknown>; key?: string;
};

async function observe(repo: Project, runs: Run[]) {
  const files: Record<string, string> = {};
  for (const [index, run] of runs.entries()) {
    const completed = new Date(asOf.getTime() - (run.hoursAgo ?? index + 1) * 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const record = {
      id: `readiness-${run.id}-${index}`,
      subject: { kind: "commit", digest: "sha1:" + repo.head },
      claims: ["readiness:core"], method: "attest", result: "pass", producer: { source: "ci" }, kind: "observation",
      payload: {
        repository: "acme/app", area: "core", target_commit: repo.head, policy_digest: sha(repo.policy),
        environment_digest: environment, checks_digest: checksDigest, run_id: run.id, completed_at: completed,
        reproduced: run.reproduced ?? true,
        checks: run.checks ?? [{ name: "test", duration_ms: run.duration === undefined ? 500 : run.duration, outcome: run.outcome ?? "success" }],
        ...run.payload,
      },
    };
    const checked = validate("evidence", record);
    assert.ok(checked.ok, JSON.stringify(checked.errors));
    const signed = signReceipt(record, { private_key: run.key ?? signer.privateKey });
    files[signed.envelope.store_path.slice("refs/tenet/evidence/".length)] = JSON.stringify(signed) + "\n";
  }
  await writeRefFiles("refs/tenet/evidence", files, "observations", { cwd: repo.path });
}

const five = (change: (run: Run, index: number) => Partial<Run> = () => ({})) =>
  Array.from({ length: 5 }, (_, index) => ({ id: `run-${index}`, ...change({ id: `run-${index}` }, index) }));

async function core(repo: Project, health: "ready" | "declined" | "unknown" = "ready", verify: unknown = key) {
  const report = await readinessReport(repo.path, { core: health }, { asOf, key: verify as never });
  return { report, area: report.areas.find((area) => area.name === "core")! };
}

test("ready-five-comparable-runs: every criterion met is reported ready", async (t) => {
  const repo = await project(t);
  await observe(repo, five());
  const { report, area } = await core(repo);
  assert.deepEqual(area.criteria, {
    owner: "met", checks: "met", "protected-paths": "met", environment: "met", "checks-speed-stability": "met", health: "met",
  });
  assert.equal(area.state, "ready");
  assert.deepEqual(area.lanes_held, []);
  assert.deepEqual(area.evidence, {
    mode: "report only", window: { from: "2026-12-17T12:00:00Z", to: "2026-12-24T12:00:00Z" },
    runs: 5, reproductions: 5, missing: [],
  });
  const text = readinessText(report);
  assert.match(text, /core: ready/);
  assert.match(text, /report only · 2026-12-17T12:00:00Z to 2026-12-24T12:00:00Z · 5 comparable runs, 5 reproductions/);
});

test("health is never assumed, and a known decline wins", async (t) => {
  const repo = await project(t);
  await observe(repo, five());
  const unknown = await core(repo, "unknown");
  assert.equal(unknown.area.state, "unknown");
  assert.equal(unknown.area.criteria.health, "unknown");
  assert.match(unknown.area.evidence!.missing.join("\n"), /health/);
  const declined = await core(repo, "declined");
  assert.equal(declined.area.state, "declined");
  assert.deepEqual(declined.area.lanes_held, ["express", "quick"]);
});

test("missing-failed-or-stale-sample: a missing fact is named and never yields ready", async (t) => {
  type Case = [string, Run[], "met" | "missing" | "unknown", "met" | "unknown"];
  const one = (index: number, change: Partial<Run>) => five((_, at) => at === index ? change : {});
  const cases: Case[] = [
    ["four runs", five().slice(1), "unknown", "met"],
    ["a failed run", one(2, { outcome: "failure" }), "missing", "met"],
    ["a timed-out run", one(0, { outcome: "timed_out", duration: null }), "missing", "met"],
    ["a slow run", one(1, { duration: 1001 }), "missing", "met"],
    ["an unverified duration", one(1, { duration: null }), "unknown", "met"],
    ["a check that did not run", one(3, { checks: [{ name: "lint", duration_ms: 1, outcome: "success" }] }), "unknown", "met"],
    ["a stale run", one(4, { hoursAgo: 24 * 7 + 1 }), "unknown", "met"],
    ["a run from the future", one(4, { hoursAgo: -1 }), "unknown", "met"],
    ["a failed run is not replaced by an older good one",
      [...one(0, { outcome: "failure" }), { id: "run-older", hoursAgo: 30 }], "missing", "met"],
    ["an older failure outside the latest five", [...five(), { id: "run-older", hoursAgo: 30, outcome: "failure" }], "met", "met"],
    ["one reproduction", five((_, index) => ({ reproduced: index === 0 })), "met", "unknown"],
    ["one run id twice", [{ id: "run-0" }, { id: "run-0", hoursAgo: 2 }], "unknown", "unknown"],
    ["no observations", [], "unknown", "unknown"],
  ];
  for (const [name, runs, speed, reproduced] of cases) {
    const repo = await project(t);
    if (runs.length) await observe(repo, runs);
    const { area } = await core(repo);
    assert.equal(area.criteria["checks-speed-stability"], speed, name);
    assert.equal(area.criteria.environment, reproduced, name);
    const ready = speed === "met" && reproduced === "met";
    assert.equal(area.state, ready ? "ready" : "unknown", name);
    assert.equal(area.evidence!.missing.length === 0, ready, name);
  }
});

test("only verified observations of this repository, area, policy and checks count", async (t) => {
  const other = pair();
  const changes: Array<[string, Partial<Run>]> = [
    ["another key", { key: other.privateKey }],
    ["another repository", { payload: { repository: "acme/other" } }],
    ["another area", { payload: { area: "docs" } }],
    ["another policy", { payload: { policy_digest: sha("other") } }],
    ["other checks", { payload: { checks_digest: sha("other") } }],
    ["a commit outside the target's history", { payload: { target_commit: "0".repeat(40) } }],
  ];
  for (const [name, change] of changes) {
    const repo = await project(t);
    await observe(repo, five(() => change));
    const { area } = await core(repo);
    assert.equal(area.criteria.environment, "unknown", name);
    assert.equal(area.criteria["checks-speed-stability"], "unknown", name);
  }
  const repo = await project(t);
  await observe(repo, five((_, index) => index ? { payload: { environment_digest: sha("environment two") } } : {}));
  const mixed = await core(repo);
  assert.equal(mixed.area.criteria["checks-speed-stability"], "unknown", "environments are not mixed");
  const noKey = await core(repo, "ready", null);
  assert.equal(noKey.area.criteria.environment, "unknown");
  assert.match(noKey.area.evidence!.missing.join("\n"), /key/);
});

test("target-config-change: the protected target decides, not the workspace", async (t) => {
  const repo = await project(t);
  await observe(repo, five());
  // A workspace edit neither loosens the limit nor discards the evidence.
  await repo.write("tenet.yaml", policyText("", 999999));
  assert.equal((await core(repo)).area.state, "ready");
  repo.git(["commit", "-qam", "raise the limit"]);
  repo.git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  const changed = await core(repo);
  assert.equal(changed.area.state, "unknown");
  assert.equal(changed.area.criteria.environment, "unknown");
});

test("an unpinned check, no protected target and a missing area are named", async (t) => {
  const unpinned = await project(t, policyText("", 1000, false) +
    "readiness:\n  areas:\n    core: {checks: {browser: {max_duration_ms: 5}}}\n    gone: {checks: {test: {max_duration_ms: 5}}}\n");
  const { report, area } = await core(unpinned);
  assert.equal(area.criteria.checks, "missing");
  assert.match(area.evidence!.missing.join("\n"), /browser/);
  assert.match(readinessText(report), /gone/);

  const local = await project(t);
  await observe(local, five());
  local.git(["update-ref", "-d", "refs/remotes/origin/main"]);
  const none = await core(local);
  assert.equal(none.area.state, "unknown");
  assert.equal(none.area.criteria.owner, "unknown");
  assert.match(none.area.evidence!.missing.join("\n"), /default branch/);
});

test("no-opt-in-identical: without the key the report is what it was, whatever evidence exists", async (t) => {
  const repo = await project(t, policyText("", 1000, false));
  await observe(repo, five());
  const report = await readinessReport(repo.path, {}, { asOf, key });
  assert.deepEqual(report, {
    areas: [{
      name: "core", source: "tenet.yaml", owners: ["ana"], state: "unknown",
      criteria: { owner: "met", checks: "met", "protected-paths": "met", environment: "unknown",
        "checks-speed-stability": "unknown", health: "unknown" },
      lanes_held: ["express", "quick"],
    }],
    approvals: { express: 0, quick: 0, careful: 1, deep: 2, protected: "forge-verified" },
  });
  const run = spawnSync(process.execPath, [cli, "doctor", "--readiness"], { cwd: repo.path, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "core: unknown (owners: ana)\n" +
    "  not met: environment unknown, checks-speed-stability unknown, health unknown\n" +
    "  not ready for express or quick work (report only; Tenet does not stop it)\n" +
    "Human decisions by lane: express 0, quick 0, careful 1, deep 2; protected changes forge-verified (report only)\n");
});

test("the command reads signed observations with the recorder's key and leaves health unknown", async (t) => {
  const repo = await project(t);
  const now = Math.round((asOf.getTime() - Date.now()) / 3_600_000);
  await observe(repo, five((_, index) => ({ hoursAgo: now + index + 1 })));
  const run = spawnSync(process.execPath, [cli, "doctor", "--readiness", "--json"], {
    cwd: repo.path, encoding: "utf8", env: { ...process.env, TENET_SIGNING_KEY: signer.privateKey },
  });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const [area] = JSON.parse(run.stdout).result.areas;
  assert.equal(area.criteria.environment, "met", run.stdout);
  assert.equal(area.criteria["checks-speed-stability"], "met", run.stdout);
  assert.equal(area.criteria.health, "unknown");
  assert.equal(area.state, "unknown");
});

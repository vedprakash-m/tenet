import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { writeRefFiles } from "../../dist/core/git.js";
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

function policyText(extra = "", limit = 10, optIn = true) {
  return `standard: "0.1.0"
level: observe
rules: {protected-surfaces: enforce}
owners:
  - {id: ana, name: Ana, roles: [owner], keys: [], forge_accounts: [ana]}
areas:
  core: {paths: ["src/**"], owners: [ana]}
ci: {mode: existing-job, test_workflow: .github/workflows/ci.yml}
checks:
  test: {run: node --test, report: none}
${optIn ? `readiness:\n  areas:\n    core: {max_run_minutes: ${limit}}\n` : ""}${extra}`;
}

type Project = TemporaryRepository & { head: string };

async function project(t: { after: (hook: () => Promise<void>) => void }, policy = policyText()): Promise<Project> {
  const repo = await tmpRepo("evidence");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", policy);
  await repo.write(".github/workflows/ci.yml", "name: CI\n");
  await repo.write("tenet.lock", "{}\n");
  repo.git(["add", "tenet.yaml", "tenet.lock", ".github"]);
  repo.git(["commit", "-qm", "policy"]);
  repo.git(["remote", "add", "origin", "https://github.com/acme/app.git"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["update-ref", "refs/remotes/origin/main", head]);
  repo.git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  return Object.assign(repo, { head });
}

type Run = { id: string; attempt?: number; hoursAgo?: number; minutes?: number; result?: string; commit?: string };
type List = { complete?: boolean; repository?: string; key?: string; from?: Date; to?: Date; tip?: string };

const utc = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");

/** Write one signed list of test runs, as the recorder will. */
async function observe(repo: Project, runs: Run[], list: List = {}) {
  const to = utc((list.to ?? asOf).getTime());
  const tip = list.tip ?? repo.head;
  const record = {
    id: `test-runs-${to.replace(/[-:]/g, "")}`,
    subject: { kind: "commit", digest: "sha1:" + tip },
    claims: ["readiness:test-runs"], method: "observe", result: "pass", producer: { source: "ci" }, kind: "observation",
    payload: {
      repository: list.repository ?? "acme/app",
      window: { from: utc(list.from?.getTime() ?? asOf.getTime() - 30 * 24 * 3_600_000), to },
      complete: list.complete ?? true,
      runs: runs.map((run, index) => {
        const completed = asOf.getTime() - (run.hoursAgo ?? index + 1) * 3_600_000;
        return {
          run_id: run.id, attempt: run.attempt ?? 1, commit: run.commit ?? repo.head,
          started_at: utc(completed - (run.minutes ?? 5) * 60_000), completed_at: utc(completed),
          result: run.result ?? "success",
        };
      }),
    },
  };
  const checked = validate("evidence", record);
  assert.ok(checked.ok, JSON.stringify(checked.errors));
  const signed = signReceipt(record, { private_key: list.key ?? signer.privateKey });
  assert.equal(signed.envelope.store_path, `refs/tenet/evidence/sha1:${tip}/${record.id}.json`);
  await writeRefFiles("refs/tenet/evidence", { [signed.envelope.store_path.slice("refs/tenet/evidence/".length)]:
    JSON.stringify(signed) + "\n" }, "test runs", { cwd: repo.path });
}

const five = (change: (run: Run, index: number) => Partial<Run> = () => ({})): Run[] =>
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
    owner: "met", checks: "met", "protected-paths": "met", environment: "not-claimed",
    "checks-speed-stability": "met", health: "met",
  });
  assert.equal(area.state, "ready");
  assert.deepEqual(area.lanes_held, []);
  assert.deepEqual(area.evidence, {
    mode: "report only", window: { from: "2026-12-17T12:00:00Z", to: "2026-12-24T12:00:00Z" },
    runs: 5, successful_runs: 5, listed_to: "2026-12-24T12:00:00Z", missing: [],
  });
  const text = readinessText(report);
  assert.match(text, /core: ready/);
  assert.match(text, /report only · .* · 5 completed runs, 5 successful · listed to 2026-12-24T12:00:00Z · environment not claimed/);
  assert.doesNotMatch(text, /not met/);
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
  const one = (index: number, change: Partial<Run>) => five((_, at) => at === index ? change : {});
  const older = (change: Partial<Run>) => [...five(), { id: "run-older", hoursAgo: 30, ...change }];
  const cases: Array<[string, Run[] | null, "met" | "missing" | "unknown", List?]> = [
    ["four runs", five().slice(1), "unknown"],
    ["a failed run", one(2, { result: "failure" }), "missing"],
    ["a timed-out run", one(0, { result: "timed_out" }), "missing"],
    ["a slow run", one(1, { minutes: 11 }), "missing"],
    ["a run exactly on the limit", one(1, { minutes: 10 }), "met"],
    ["a run before the seven days", one(4, { hoursAgo: 24 * 7 + 1 }), "unknown"],
    ["a run after the list was made", one(4, { hoursAgo: -1 }), "unknown"],
    ["a failed run is not replaced by an older good one",
      [...one(0, { result: "failure" }), { id: "run-older", hoursAgo: 30 }], "missing"],
    ["an older failure outside the latest five", older({ result: "failure" }), "met"],
    ["five attempts of one run", five((_, index) => ({ id: "run-0", attempt: index + 1 })), "unknown"],
    ["a failed first attempt", [{ id: "run-0", attempt: 2 }, { id: "run-0", result: "failure" }, ...five().slice(2)], "missing"],
    ["one attempt listed twice differently", [...five(), { id: "run-0", hoursAgo: 9 }], "unknown"],
    ["a list with a gap", five(), "unknown", { complete: false }],
    ["a list for another repository", five(), "unknown", { repository: "acme/other" }],
    ["a list signed by another key", five(), "unknown", { key: pair().privateKey }],
    ["a commit outside the default branch", one(0, { commit: "0".repeat(40) }), "unknown"],
    ["no list", null, "unknown"],
  ];
  for (const [name, runs, expected, list] of cases) {
    const repo = await project(t);
    if (runs) await observe(repo, runs, list);
    const { area } = await core(repo);
    assert.equal(area.criteria["checks-speed-stability"], expected, name);
    assert.equal(area.state, expected === "met" ? "ready" : "unknown", name);
    assert.equal(area.evidence!.missing.length === 0, expected === "met", name);
  }
});

test("a window shorter than seven days counts only when it already proves everything", async (t) => {
  // A busy project: the writer read only the newest runs, so the window starts at the oldest one read whole.
  const from = new Date(asOf.getTime() - 10 * 3_600_000);
  const enough = await project(t);
  await observe(enough, five(), { from });
  assert.equal((await core(enough)).area.state, "ready");

  const few = await project(t);
  await observe(few, five().slice(1), { from });
  const short = (await core(few)).area;
  assert.equal(short.state, "unknown");
  assert.match(short.evidence!.missing.join("\n"), /4 of 5 completed runs/);
});

test("a newer list that cannot be verified is not replaced by an older one", async (t) => {
  const repo = await project(t);
  await observe(repo, five(), { to: new Date(asOf.getTime() - 1_800_000) });
  assert.equal((await core(repo)).area.state, "ready");
  await observe(repo, five(), { key: pair().privateKey });
  const { area } = await core(repo);
  assert.equal(area.state, "unknown");
  assert.match(area.evidence!.missing.join("\n"), /does not verify/);
  const noKey = await core(repo, "ready", null);
  assert.match(noKey.area.evidence!.missing.join("\n"), /key/);
});

test("target-config-change: the protected target decides, not the workspace", async (t) => {
  const repo = await project(t);
  await observe(repo, five(), { to: new Date(asOf.getTime() - 60_000) });
  // A workspace edit neither loosens the limit nor discards the runs.
  await repo.write("tenet.yaml", policyText("", 999999));
  assert.equal((await core(repo)).area.state, "ready");
  repo.git(["commit", "-qam", "raise the limit"]);
  repo.git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  await observe(repo, five(), { tip: repo.git(["rev-parse", "HEAD"]).trim() });
  const changed = await core(repo);
  assert.equal(changed.area.state, "unknown");
  assert.match(changed.area.evidence!.missing.join("\n"), /not comparable/);
});

/** Commit one file on the default branch and return the new tip. */
async function advance(repo: Project, file: string, content: string): Promise<string> {
  await repo.write(file, content);
  repo.git(["add", file]);
  repo.git(["commit", "-qm", "advance"]);
  const tip = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["update-ref", "refs/remotes/origin/main", tip]);
  return tip;
}

test("a list signed for an older tip says nothing about the current one", async (t) => {
  const repo = await project(t);
  await observe(repo, five(), { to: new Date(asOf.getTime() - 60_000) });
  assert.equal((await core(repo)).area.state, "ready");
  const tip = await advance(repo, "src/a.ts", "export {};\n");
  const { area } = await core(repo);
  assert.equal(area.state, "unknown");
  assert.match(area.evidence!.missing.join("\n"), /no list for the current commit yet/);
  await observe(repo, five(), { tip });
  assert.equal((await core(repo)).area.state, "ready", "a list for the new tip speaks for it");
});

for (const [form, configured] of [["name", "CI"], ["bare file", "ci.yml"], ["path", ".github/workflows/ci.yml"]]) {
  test(`the test workflow given by ${form} is resolved and its bytes compared`, async (t) => {
    const repo = await project(t, policyText().replace("test_workflow: .github/workflows/ci.yml", `test_workflow: ${configured}`));
    await observe(repo, five(), { to: new Date(asOf.getTime() - 60_000) });
    assert.equal((await core(repo)).area.state, "ready");
    const tip = await advance(repo, ".github/workflows/ci.yml", "name: CI\non: push\n");
    await observe(repo, five(), { tip });
    const { area } = await core(repo);
    assert.equal(area.state, "unknown");
    assert.match(area.evidence!.missing.join("\n"), /not comparable/);
  });
}

test("a test workflow that cannot be resolved is unknown, never equal", async (t) => {
  for (const configured of ["Nope", "nope.yml", ".github/workflows/nope.yml"]) {
    const repo = await project(t, policyText().replace("test_workflow: .github/workflows/ci.yml", `test_workflow: ${configured}`));
    await observe(repo, five());
    const { area } = await core(repo);
    assert.equal(area.state, "unknown", configured);
    assert.match(area.evidence!.missing.join("\n"), /test workflow .* not found/, configured);
  }
});

test("protected paths count only when the required files exist and are covered", async (t) => {
  const repo = await project(t, policyText("protect: [\"infra/**\"]\n"));
  await observe(repo, five(), { to: new Date(asOf.getTime() - 120_000) });
  const uncovered = (await core(repo)).area;
  assert.equal(uncovered.criteria["protected-paths"], "missing");
  assert.equal(uncovered.state, "unknown");
  assert.match(uncovered.evidence!.missing.join("\n"), /protected paths: infra\/\*\* matches no file/);

  const covered = await advance(repo, "infra/main.tf", "x\n");
  await observe(repo, five(), { tip: covered, to: new Date(asOf.getTime() - 60_000) });
  assert.equal((await core(repo)).area.criteria["protected-paths"], "met");

  repo.git(["rm", "-q", "tenet.lock"]);
  repo.git(["commit", "-qm", "drop the lock"]);
  repo.git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  const unlocked = (await core(repo)).area;
  assert.equal(unlocked.criteria["protected-paths"], "missing");
  assert.match(unlocked.evidence!.missing.join("\n"), /protected paths: tenet\.lock is not on the default branch/);
});

test("a newer list for another commit does not hide the current one", async (t) => {
  const repo = await project(t);
  await observe(repo, five(), { to: new Date(asOf.getTime() - 60_000) });
  await observe(repo, five(), { tip: "1".repeat(40) });
  assert.equal((await core(repo)).area.state, "ready");
});

test("no pinned check, no default branch and a missing area are named", async (t) => {
  const bare = await project(t, policyText("    gone: {max_run_minutes: 5}\n").replace(/checks:\n.*\n/, ""));
  const { report, area } = await core(bare);
  assert.equal(area.criteria.checks, "missing");
  assert.match(readinessText(report), /readiness\.areas\.gone names no area/);

  const local = await project(t);
  await observe(local, five());
  local.git(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
  const none = await core(local);
  assert.equal(none.area.state, "unknown");
  assert.equal(none.area.criteria.owner, "unknown");
  assert.match(none.area.evidence!.missing.join("\n"), /default branch is not known/);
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
  await observe(repo, five((_, index) => ({ hoursAgo: now + index + 1 })), { to: new Date() });
  const run = spawnSync(process.execPath, [cli, "doctor", "--readiness", "--json"], {
    cwd: repo.path, encoding: "utf8", env: { ...process.env, TENET_SIGNING_KEY: signer.privateKey },
  });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const [area] = JSON.parse(run.stdout).result.areas;
  assert.equal(area.criteria.environment, "not-claimed", run.stdout);
  assert.equal(area.criteria["checks-speed-stability"], "met", run.stdout);
  assert.equal(area.criteria.health, "unknown");
  assert.equal(area.state, "unknown");
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { jcs, sha256, ulid } from "../../dist/core/hash.js";
import { consecutiveFailures, workGateRoute } from "../../dist/work/routing.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = path.join(root, "dist", "cli.js");
const propose = fileURLToPath(new URL("../../kit/loops", import.meta.url));

function invoke(cwd: string, args: string[], expected = 0) {
  const execution = spawnSync(process.execPath, [cli, "--json", "--offline", ...args], { cwd, encoding: "utf8" });
  assert.equal(execution.status, expected, execution.stdout + "\n" + execution.stderr);
  return JSON.parse(execution.stdout);
}

async function setup(t: TestContext) {
  const repo = await tmpRepo("work");
  t.after(() => repo.cleanup());
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\npaths: {records: tenet}\nlevel: observe\nchecks: {}\n");
  await repo.write(".gitignore", ".tenet/\n");
  repo.git(["add", "--all"]);
  repo.git(["commit", "-qm", "seed"]);
  return repo;
}

async function careful(t: TestContext) {
  const repo = await setup(t);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  const branch = repo.git(["branch", "--show-current"]).trim();
  const created = invoke(repo.path, ["new", "--title", "Careful change", "--type", "feature",
    "--work-type", "feature", "--base", branch, "--lane", "careful"]).result;
  assert.equal(created.work.alias, "CP-0001");
  assert.equal(created.work.station, "intake");
  assert.equal(created.events.length, 1);
  assert.equal(repo.git(["rev-parse", "HEAD"]).trim(), base);
  const folder = "tenet/packets/CP-0001-careful-change";
  const written = JSON.parse(await readFile(path.join(repo.path, folder, "events", created.events[0] + ".json"), "utf8"));
  assert.equal(written.type, "work.created");
  assert.equal(written.work, "CP-0001");
  await repo.write(folder + "/tasks.yaml", "tasks:\n  - {id: T-1, text: First}\n");
  repo.git(["add", "--all"]);
  repo.git(["commit", "-qm", "record fixture"]);
  return { ...repo, folder, created: written.id };
}

test("quick new leaves the repository untouched and quick run observations are local and idempotent", async (t) => {
  const repo = await setup(t);
  const reply = invoke(repo.path, ["new", "--title", "Quick change", "--type", "feature", "--work-type", "feature", "--lane", "quick"]);
  assert.deepEqual(reply.result, { branch: null, events: [], work: null,
    next: { who: "person", action: "open-pull-request", command: null } });
  assert.equal(repo.git(["status", "--porcelain=v1"]).trim(), "");
  const request = {
    schema_version: 1, type: "run.started", work: "pr-42", by: "runner", run_id: "runtime-1", seq: 0,
    data: { actor_chain: ["runner", "adapter", "builder"], usage: { input_tokens: 10 } },
  };
  await repo.write(".tenet/run.json", JSON.stringify(request));
  const first = invoke(repo.path, ["record", "--run", ".tenet/run.json"]);
  assert.equal(first.result.events.length, 1);
  const second = invoke(repo.path, ["record", "--run", ".tenet/run.json"]);
  assert.deepEqual(second.result.events, []);
  assert.equal(second.errors[0].code, "TN-WORK-DUPLICATE");
  const work = invoke(repo.path, ["inspect", "--work", "pr-42"]);
  assert.deepEqual(work.result.runs.map((event) => event.type), ["run.started"]);
  const output = await readdir(path.join(repo.path, ".tenet", "runs", "pr-42", "events"));
  assert.equal(output.length, 1);
  await repo.write(".tenet/run.json", JSON.stringify({ ...request, seq: 1, data: { environment: { transcript: "hidden" } } }));
  assert.equal(invoke(repo.path, ["record", "--run", ".tenet/run.json"], 1).errors[0].code, "TN-SCHEMA");
  assert.equal(repo.git(["status", "--porcelain=v1"]).trim(), "");
});

test("a careful packet has one creation and repeated task completion has no second event", async (t) => {
  const repo = await careful(t);
  assert.equal(invoke(repo.path, ["status"]).result.work.alias, "CP-0001");
  const done = invoke(repo.path, ["task", "done", "T-1"]).result;
  assert.equal(done.events.length, 1);
  const duplicate = invoke(repo.path, ["task", "done", "T-1"]);
  assert.deepEqual(duplicate.result.events, []);
  assert.equal(duplicate.errors[0].code, "TN-WORK-DUPLICATE");
  assert.equal(invoke(repo.path, ["task", "done", "T-9"], 2).errors[0].code, "TN-USAGE-WORK");
  assert.deepEqual(invoke(repo.path, ["next"]).result.next_actions.map((item) => item.action), ["wait-for-evidence"]);
});

test("renewing a lease carries its fence and keeps release idempotent", async (t) => {
  const repo = await careful(t);
  const first = invoke(repo.path, ["lease", "--paths", "src/one", "--minutes", "5"]).result;
  const renewal = invoke(repo.path, ["lease", "--paths", "src/one", "--minutes", "7"]).result;
  assert.equal(renewal.events.length, 2);
  const folder = path.join(repo.path, repo.folder, "events");
  const take = JSON.parse(await readFile(path.join(folder, renewal.lease.id + ".json"), "utf8"));
  assert.deepEqual([take.data.renews, take.data.fence], [first.lease.id, first.lease.id]);
  const repeated = invoke(repo.path, ["release", first.lease.id]);
  assert.equal(repeated.errors[0].code, "TN-WORK-DUPLICATE");
  assert.equal(invoke(repo.path, ["release", renewal.lease.id]).result.events.length, 1);
});

test("a repeated evaluation and an advisory refusal neither count nor reset a failure run", () => {
  const work = "CP-0001";
  const gates = [["one", "blocks", "refuse"], ["one", "blocks", "refuse"], ["advisory", "advises", "refuse"],
    ["two", "blocks", "refuse"], ["three", "blocks", "refuse"]].map(([subject, disposition, verdict]) =>
    ({ id: ulid("2026-12-08T12:00:00Z"), prev: [], type: "gate", work,
      data: { station: "intake", subject, policy_revision: "policy", disposition, verdict } }));
  assert.equal(workGateRoute({ verdict: "refuse", disposition: "advises" }), "advance");
  assert.deepEqual(consecutiveFailures(gates, work, "intake"), { count: 3, trigger: gates.at(-1)?.id });
});

test("the third distinct blocking evaluation records one escalation and resume restores a partial request", async (t) => {
  const repo = await careful(t);
  let previous = repo.created;
  for (const subject of ["first", "second", "third"]) {
    const id = ulid("2026-12-08T12:00:00Z");
    await repo.write(repo.folder + "/events/" + id + ".json", jcs({ id, prev: [previous], type: "gate", work: "CP-0001",
      data: { station: "intake", subject, policy_revision: "policy", verdict: "refuse", disposition: "blocks" } }) + "\n");
    previous = id;
  }
  const first = invoke(repo.path, ["escalate", "--reason", "Repeated blocking result"]).result;
  const duplicate = invoke(repo.path, ["escalate", "--reason", "Repeated blocking result"]);
  assert.equal(duplicate.errors[0].code, "TN-WORK-DUPLICATE");
  assert.equal(duplicate.result.report, first.report);
  const request = first.events.at(-1);
  assert.ok(request);
  await unlink(path.join(repo.path, repo.folder, "events", request + ".json"));
  const resumed = invoke(repo.path, ["resume"]);
  assert.equal(resumed.result.events.length, 1);
  assert.equal(resumed.result.actions[0].state, "recovered");
  assert.deepEqual(invoke(repo.path, ["resume"]).result.events, []);
});

test("the pack checker accepts the qualified local card with a Build producer", async (t) => {
  const repo = await setup(t);
  await mkdir(path.join(repo.path, "kit", "loops"), { recursive: true });
  for (const name of ["define", "build", "verify", "fix"]) {
    await writeFile(path.join(repo.path, "kit", "loops", name + ".yaml"), await readFile(path.join(propose, name + ".yaml")));
  }
  const { packLoopFindings } = await import("../../dist/specs/pack-loops.js");
  assert.deepEqual(await packLoopFindings(repo.path), []);
  await unlink(path.join(repo.path, "kit", "loops", "build.yaml"));
  assert.ok((await packLoopFindings(repo.path)).some((item) => item.file === "kit/loops/verify.yaml"));
});

test("managed agents build leaves surrounding text and unmanaged skill collisions alone", async (t) => {
  const repo = await setup(t);
  const { agentsBlock } = await import("../../dist/install/writes.js");
  const block = await agentsBlock(path.join(root, "kit"), "0.2.0", null);
  const instructions = "# Owner notes\n\n" + block;
  const skill = ".agents/skills/tenet-draft-specs/SKILL.md";
  await repo.write("AGENTS.md", instructions);
  await repo.write(skill, "# Local skill\n");
  await repo.write(".tenet/manifest.json", JSON.stringify({ schema_version: 1, version: "0.2.0",
    created: [{ path: "AGENTS.md", sha256: sha256(Buffer.from(instructions)) }],
    blocks: [{ path: "AGENTS.md", kind: "markdown", marker: "<!-- tenet:begin v0.2.0 -->", previous_block: null }],
    keys: [],
  }));
  const checked = invoke(repo.path, ["build", "--target", "agents-md", "--check"], 1);
  assert.deepEqual(checked.result.wrote, []);
  assert.deepEqual(checked.result.collisions, [skill]);
  invoke(repo.path, ["build", "--target", "agents-md"]);
  assert.equal(await readFile(path.join(repo.path, "AGENTS.md"), "utf8"), instructions);
  assert.equal(await readFile(path.join(repo.path, skill), "utf8"), "# Local skill\n");
});

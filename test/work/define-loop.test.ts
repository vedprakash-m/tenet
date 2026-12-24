import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { buildVerify } from "../verify/build.ts";

buildVerify();
const { workNew, workNext } = await import("../../dist/work/operations.js");
const { workMove } = await import("../../dist/work/records.js");
const { workAssign, workResult, recordPinTests } = await import("../../dist/work/assignments.js");
const { sha256 } = await import("../../dist/core/hash.js");

const definition = "## Acceptance\nImplements: R-1\n- [AB-1] returns a greeting\n";

async function fixture(level = "observe") {
  const repo = await tmpRepo("define-loop");
  await repo.write("tenet.yaml", `standard: 0.4.1\nlevel: ${level}\n`);
  await repo.write(".gitignore", ".tenet/\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]); repo.git(["branch", "-M", "main"]);
  const options = { cwd: repo.path };
  const created = await workNew({ title: "Greeting", type: "feature", workType: "feature", lane: "careful", base: "main" }, options);
  const work = created.result.work!.alias;
  repo.git(["add", "tenet"]); repo.git(["commit", "-qm", "packet"]);
  await workMove(work, "define", undefined, options);
  const folder = `tenet/packets/${(await readdir(path.join(repo.path, "tenet", "packets"))).find((name) => name.startsWith(work))}`;

  const next = async () => (await workNext(work, options)).next_actions[0]!;
  /** Runs the agent step `next` names, as a host would, and accepts its result. */
  const run = async (write: Record<string, string> = {}, proposed: unknown[] = []) => {
    const command = (await next()).command ?? "";
    const step = /--step (\S+)/.exec(command)?.[1];
    assert.ok(step, `no step in ${JSON.stringify(command)}`);
    const attempt = /--attempt (\d+)/.exec(command)?.[1];
    const { assignment, digest } = (await workAssign(work, { step, ...(attempt ? { attempt: Number(attempt) } : {}) }, options)).result;
    const outputs: string[] = [];
    for (const [filename, contents] of Object.entries(write)) {
      await repo.write(filename, contents);
      outputs.push(`${filename}@sha256:${sha256(Buffer.from(contents))}`);
    }
    await repo.write(".tenet/result.json", JSON.stringify({ work, step, attempt: assignment.attempt,
      assignment_digest: digest, outputs, proposed_events: proposed }));
    await workResult(work, ".tenet/result.json", options);
    return step;
  };
  const shape = (extra = "") => {
    const criteria = JSON.stringify({ schema_version: 1, work, implements: ["R-1"], acceptance: [{ id: "AB-1",
      text: "returns a greeting", class: "behavior", methods: ["test"], pass_rule: "binary", test_ids: ["AB-1"] }] }) + "\n";
    return run({ [`${folder}/definition.md`]: definition + extra, [`${folder}/criteria.json`]: criteria });
  };
  const gates = async () => {
    const directory = path.join(repo.path, folder, "events");
    const events = await Promise.all((await readdir(directory)).map(async (name) =>
      JSON.parse(await readFile(path.join(directory, name), "utf8")) as { type: string; data: Record<string, any> }));
    return events.filter((event) => event.type === "gate");
  };
  return { repo, work, folder, options, next, run, shape, gates };
}

const review = (payload: Record<string, unknown>) => ({ type: "evidence.recorded", data: {
  kind: "review", subject: { kind: "definition", digest: "sha256:" + "a".repeat(64) }, claims: ["review-converged"],
  method: "review", result: "pass", producer: { source: "local" }, payload: { round: 1, judge: "spec-reviewer", model_family: "fixture",
    status: "complete", findings: [], invalid: [], resolved: [], requires_human: false, ...payload },
} });
const finding = { findings: [{ id: "F-1", origin: "introduced", substantiated: true, location: "src/a.ts:1" }] };

test("next offers review once shape is accepted, and a review appends one define gate", async () => {
  const work = await fixture();
  try {
    assert.equal(await work.shape(), "shape");
    assert.equal(await work.run({}, [review({})]), "review");
    const [gate, ...rest] = await work.gates();
    assert.deepEqual(rest, []);
    assert.equal(gate!.data.station, "define");
    assert.equal(gate!.data.verdict, "advance");
    assert.match(gate!.data.subject.digest, /^sha256:/);
    assert.match(gate!.data.policy_revision, /^sha256:/);
    assert.ok(gate!.data.snapshot && gate!.data.argument && gate!.data.evaluated_at);
    const action = await work.next();
    assert.equal(action.who, "recorder");
    assert.equal(action.command, "git fetch --no-tags origin refs/tenet/records:refs/tenet/records");
    await assert.rejects(recordPinTests(work.work, work.options), { code: "TN-WORK-PIN" });
  } finally { await work.repo.cleanup(); }
});

test("a review that reports nothing goes to the person, not to another round", async () => {
  const work = await fixture("verify");
  try {
    await work.shape();
    await work.run();
    assert.equal((await work.gates())[0]!.data.verdict, "human gate");
    assert.equal((await work.next()).who, "recorder");
  } finally { await work.repo.cleanup(); }
});

test("an enforced refusal goes back to shape until the rounds or the stop threshold run out", async () => {
  const work = await fixture("verify");
  try {
    await work.shape();
    await work.run({}, [review(finding)]);
    assert.equal((await work.gates())[0]!.data.verdict, "refuse");
    assert.equal((await work.next()).command, `tenet assign --step shape --attempt 2 --work ${work.work}`);
    assert.equal(await work.shape("- [AB-2] rejects an empty name\n"), "shape");
    assert.equal(await work.run({}, [review(finding)]), "review");
    assert.equal((await work.gates()).length, 2);
    await work.shape("- [AB-2] rejects a blank name\n");
    await work.run({}, [review(finding)]);
    assert.equal((await work.gates()).filter((gate) => gate.data.stop).length, 1);
    assert.equal((await work.next()).action, "escalate");
  } finally { await work.repo.cleanup(); }
});

test("an observed refusal is recorded and still goes to approve", async () => {
  const work = await fixture();
  try {
    await work.shape();
    await work.run({}, [review(finding)]);
    const [gate] = await work.gates();
    assert.equal(gate!.data.verdict, "refuse");
    assert.equal(gate!.data.disposition, "records");
    assert.equal((await work.next()).who, "recorder");
  } finally { await work.repo.cleanup(); }
});

test("a gate about an earlier definition routes nothing", async () => {
  const work = await fixture();
  try {
    await work.shape();
    await work.run({}, [review({})]);
    await work.repo.write(`${work.folder}/definition.md`, definition + "- [AB-2] rejects an empty name\n");
    assert.match((await work.next()).command ?? "", /--step review --attempt 2|--step review/);
  } finally { await work.repo.cleanup(); }
});

test("the suggested records fetch follows new records and refuses a rewritten history", async () => {
  const { fetchRecordsCommand } = await import("../../dist/work/define-loop.js");
  const [origin, clone] = [await tmpRepo("records-origin"), await tmpRepo("records-clone")];
  const ref = "refs/tenet/records";
  const publish = (...args: string[]) => {
    origin.git(["commit", "--allow-empty", "-qm", "records", ...args]);
    origin.git(["update-ref", ref, "HEAD"]);
    return origin.git(["rev-parse", ref]).trim();
  };
  const fetch = () => clone.git(fetchRecordsCommand.split(" ").slice(1));
  try {
    clone.git(["remote", "add", "origin", origin.path]);
    publish(); fetch();
    const kept = publish(); fetch();
    assert.equal(clone.git(["rev-parse", ref]).trim(), kept);
    assert.notEqual(publish("--amend", "--date", "2020-01-01T00:00:00Z"), kept);
    assert.throws(fetch, /non-fast-forward/);
    assert.equal(clone.git(["rev-parse", ref]).trim(), kept);
  } finally { await origin.cleanup(); await clone.cleanup(); }
});

test("the MCP server names the same define step as the command line", async () => {
  const { serveMcp } = await import("../../dist/cli.js");
  const { repo, work } = await fixture();
  try {
    let output = "";
    await serveMcp({ cwd: repo.path, stdin: Readable.from([JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "tenet_next", arguments: { work } } }) + "\n"]),
      stdout: { write: (text: string | Uint8Array) => { output += text; } } });
    const served = JSON.parse(output).result.structuredContent.next_actions;
    const shown = (await workNext(work, { cwd: repo.path })).next_actions;
    assert.deepEqual(served, JSON.parse(JSON.stringify(shown)));
    assert.match(served[0].command, /tenet assign --step shape/);
  } finally { await repo.cleanup(); }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parse } from "yaml";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { buildVerify, emptyDeps } from "./build.ts";

buildVerify();
const { runChecks, bundleExisting } = await import("../../dist/verify/run-checks.js");
const { decodeBundle, mergeMatrix, readBundle } = await import("../../dist/verify/bundle.js");

const tested = { commit: "a".repeat(40), head: "a".repeat(40), base: "b".repeat(40), kind: "head" };
const run = { id: "41", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 };
const policy = {
  level: "observe" as const, specs: { id_prefix: "R" },
  checks: { unit: { setup: ["setup"], run: "tests", report: "go-test-json" as const, report_from: "stdout" as const } },
};

test("repository test check serializes tests with a 600000 ms timeout", async () => {
  const configuration = parse(await readFile("tenet.yaml", "utf8")) as {
    checks: { test: { run: string; report: string } };
  };
  const command = configuration.checks.test;
  assert.match(command.run, /--test-concurrency=1(?:\s|$)/);
  assert.match(command.run, /--test-timeout=600000(?:\s|$)/);
  assert.match(command.run, /--test-reporter=junit/);
  assert.equal(command.report, "junit");
});

test("sealed checks do not pass the outer seal to their commands", async (t) => {
  const repo = await tmpRepo("verify-seal-environment");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "initial"]);
  const previous = process.env.TENET_SEALED;
  process.env.TENET_SEALED = "1";
  t.after(() => { if (previous === undefined) delete process.env.TENET_SEALED; else process.env.TENET_SEALED = previous; });
  const result = await runChecks({
    ...policy,
    checks: { unit: { run: `node -e "if (process.env.TENET_SEALED !== undefined) process.exit(1)"`, report: "none" } },
  }, { cwd: repo.path, tested, run, repository: "test/project" }, emptyDeps);
  assert.equal(result.bundle.checks[0].outcome, "success");
  assert.ok(result.bundle.checks[0]["x-subject-before"]);
});

test("test job runs setup first, captures report bytes after failure and bundles them", async () => {
  const repo = await tmpRepo("verify-bundle");
  try {
    const commands: string[] = [];
    const report = Buffer.from('{"Action":"pass","Test":"TestExample"}\n');
    const produced = await runChecks(policy, { cwd: repo.path, tested, run, repository: "test/project" }, {
      ...emptyDeps,
      execute: async (command: string) => {
        commands.push(command);
        return { exitCode: command === "setup" ? 0 : 7, stdout: command === "setup" ? Buffer.alloc(0) : report, timedOut: false };
      },
    });
    assert.deepEqual(commands, ["setup", "tests"]);
    assert.equal(produced.bundle.checks[0].exit_code, 7);
    assert.equal(produced.bundle.checks[0].outcome, "failure");
    assert.deepEqual(produced.files.get("reports/unit.json"), report);
    assert.deepEqual((await readBundle(`${repo.path}/tenet-bundle`)).bundle, produced.bundle);
    const forged = new Map(produced.files).set("reports/unit.json", Buffer.from("changed"));
    assert.throws(() => decodeBundle(forged), /digest/);
    assert.throws(() => decodeBundle(new Map(produced.files).set("../outside", report)), /unsafe/);
  } finally {
    await repo.cleanup();
  }
});

for (const level of ["observe", "protect"] as const) {
  test(`test job runs pinned commands at ${level} and marks replacement commands as proposed`, async (t) => {
    const repo = await tmpRepo(`verify-replacement-${level}`);
    t.after(repo.cleanup);
    const commands: string[] = [];
    const base = {
      ...policy, level,
      checks: {
        unit: { setup: ["base setup"], run: "base run", report: "none" as const },
        retained: { setup: ["retained setup"], run: "retained run", report: "none" as const },
        setupOnly: { setup: ["old setup"], run: "same run", report: "none" as const },
      },
    };
    const proposed = {
      unit: { setup: ["replacement setup 1", "replacement setup 2"], run: "replacement run", report: "none" as const },
      setupOnly: { setup: ["replacement setup"], run: "same run", report: "none" as const },
      added: { setup: ["new setup"], run: "new run", report: "none" as const },
    };
    const result = await runChecks(base, {
      cwd: repo.path, tested, run, repository: "test/project", proposed,
    }, {
      ...emptyDeps,
      execute: async (command) => {
        commands.push(command);
        return { exitCode: 0, stdout: Buffer.alloc(0), timedOut: false };
      },
    });
    assert.deepEqual(commands, [
      "base setup", "base run",
      "retained setup", "retained run", "old setup", "same run", "new setup", "new run",
    ]);
    assert.deepEqual(result.bundle.checks.map(({ name, outcome, "x-proposed": marked, "x-proposed-command": command }) =>
      [name, outcome, marked, command]), [["unit", "success", undefined, true], ["retained", "success", undefined, undefined],
      ["setupOnly", "success", undefined, true], ["added", "success", true, undefined]]);
  });
}

for (const level of ["verify", "assure"] as const) {
  test(`test job ignores proposed replacements and new names at ${level}`, async (t) => {
    const repo = await tmpRepo(`verify-pinned-${level}`);
    t.after(repo.cleanup);
    const commands: string[] = [];
    const result = await runChecks({ ...policy, level }, {
      cwd: repo.path, tested, run, repository: "test/project",
      proposed: {
        unit: { setup: ["replacement setup"], run: "replacement run", report: "none" as const },
        added: { run: "new run", report: "none" as const },
      },
    }, {
      ...emptyDeps,
      execute: async (command) => {
        commands.push(command);
        return { exitCode: 0, stdout: Buffer.from('{"Action":"pass","Test":"TestExample"}\n'), timedOut: false };
      },
    });
    assert.deepEqual(commands, ["setup", "tests"]);
    assert.deepEqual(result.bundle.checks.map(({ name, "x-proposed": marked }) => [name, marked]), [["unit", undefined]]);
  });
}

test("existing CI collects a missing report without running commands", async () => {
  const repo = await tmpRepo("verify-existing");
  try {
    const result = await bundleExisting(policy, { cwd: repo.path, tested, run, repository: "test/project", outcome: "success" }, {
      ...emptyDeps, execute: async () => assert.fail("no command"),
    });
    assert.equal(result.bundle.checks[0].outcome, "report-missing");
    assert.deepEqual([...result.files.keys()], ["bundle.json"]);
  } finally {
    await repo.cleanup();
  }
});

test("matrix merge keeps attempts and worst terminal status", () => {
  const report = (status: string, attempts: string[]) => ({
    runner: "junit", cases: [{ full_name: "case", status, attempts, tags: ["AB-1"] }], teardown_failed: false, inconclusive: false,
  });
  const result = mergeMatrix([report("pass", ["fail", "pass"]), report("skip", ["skip"])]);
  assert.deepEqual(result.cases, [{ full_name: "case", status: "skip", attempts: ["fail", "pass", "skip"], tags: ["AB-1"] }]);
});

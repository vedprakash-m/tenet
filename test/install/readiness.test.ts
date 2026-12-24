import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const cli = path.resolve("dist/cli.js");

async function readiness(files: Record<string, string>, args: string[] = ["--json"]) {
  const repository = await tmpRepo("readiness");
  try {
    for (const [name, text] of Object.entries(files)) await repository.write(name, text);
    return spawnSync(process.execPath, [cli, "doctor", "--readiness", ...args], { cwd: repository.path, encoding: "utf8" });
  } finally {
    await repository.cleanup();
  }
}

const yaml = `standard: "0.1.0"
level: observe
areas:
  core: {paths: ["src/**"], owners: [ana]}
  orphan: {paths: ["lib/**"]}
`;

test("each area shows its readiness and what is missing", async () => {
  const run = await readiness({ "tenet.yaml": yaml });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const output = JSON.parse(run.stdout);
  const report = output.result ?? output;
  assert.deepEqual(report.areas.map((area: { name: string }) => area.name), ["core", "orphan"]);
  const [core, orphan] = report.areas;
  assert.equal(core.state, "unknown");
  assert.equal(core.criteria.owner, "met");
  assert.equal(orphan.criteria.owner, "missing");
  assert.equal(core.criteria.checks, "missing");
  assert.equal(core.criteria.environment, "unknown");
  assert.deepEqual(core.lanes_held, ["express", "quick"]);
  assert.deepEqual(report.approvals, { express: 0, quick: 0, careful: 1, deep: 2, protected: "forge-verified" });
});

test("a project without areas says so", async () => {
  const run = await readiness({ "tenet.yaml": 'standard: "0.1.0"\n' }, []);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /No areas/);
});

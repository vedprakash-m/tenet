import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { sectionDigest } from "../../dist/specs/sections.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const cli = path.resolve("dist/cli.js");

function run(cwd: string, args: string[]) {
  const env = { ...process.env, TENET_TEST_REGISTRY_INTEGRITY: "not-found" };
  delete env.TENET_INSTALL_INTEGRITY;
  const child = spawnSync(process.execPath, [cli, "--json", "--cwd", cwd, ...args], {
    cwd: process.cwd(), env, encoding: "utf8", windowsHide: true,
  });
  return { code: child.status ?? 1, envelope: JSON.parse(child.stdout) };
}

test("[AB-1] command docs show the exact onboarding and level usage gates", async (t) => {
  const repo = await tmpRepo("commands-docs");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  await repo.write("README.md", "# Fixture\n");
  repo.git(["add", "README.md"]);
  repo.git(["commit", "-qm", "fixture"]);
  assert.equal(run(repo.path, ["init", "--yes", "--offline"]).code, 0);
  const missing = run(repo.path, ["check"]);
  assert.equal(missing.code, 1);
  assert.deepEqual(missing.envelope.errors.map(({ code }: { code: string }) => code), ["TN-ONBOARD-REQUIRED"]);
  const body = "- R-1 Retry once. {origin: asked}\n";
  const front = { tenet: { spec: 1, doc: "intent", level: "L1", version: "0.1", owner: "owner" },
    sections: { requirements: { state: "draft", digest: sectionDigest(body), flags: [] } } };
  await repo.write("tenet/intent.md", `---\n${JSON.stringify(front, null, 2)}\n---\n## Requirements\n${body}`);
  assert.equal(repo.git(["status", "--porcelain", "--", "tenet/intent.md"]).trim().startsWith("??"), true);
  const draft = run(repo.path, ["check"]);
  assert.equal(draft.code, 0, JSON.stringify(draft.envelope));
  assert.deepEqual(draft.envelope.result.summary, { errors: 0, warnings: 0, advises: 0 });
  const level = run(repo.path, ["level"]);
  assert.equal(level.code, 2);
  assert.equal(level.envelope.errors[0].code, "TN-USAGE-LEVEL");
  const policy = run(repo.path, ["level", "verify"]);
  assert.equal(policy.code, 4);
  assert.equal(policy.envelope.errors[0].code, "TN-POLICY-RULE-DECISION");
  const humanPolicy = spawnSync(process.execPath, [cli, "--cwd", repo.path, "level", "verify"], {
    cwd: process.cwd(), encoding: "utf8", windowsHide: true,
  });
  assert.equal(humanPolicy.status, 4);
  assert.match(humanPolicy.stdout + humanPolicy.stderr, /requires an approved change-policy decision/);
  assert.doesNotMatch(humanPolicy.stdout + humanPolicy.stderr, /TN-POLICY-RULE-DECISION/);
  const agent = run(repo.path, ["agent", "check", "builder"]);
  assert.equal(agent.code, 0, JSON.stringify(agent.envelope));
  assert.equal(agent.envelope.result.cards[0].name, "builder");
  const allAgents = run(repo.path, ["agent", "check"]);
  assert.equal(allAgents.code, 0, JSON.stringify(allAgents.envelope));
  assert.ok(allAgents.envelope.result.cards.length > 1);
  const build = run(repo.path, ["build", "--target", "agents-md", "--check"]);
  assert.equal(build.code, 0, JSON.stringify(build.envelope));
  assert.deepEqual(build.envelope.result.wrote, []);
  const skill = run(repo.path, ["skill", "list"]);
  assert.equal(skill.code, 0, JSON.stringify(skill.envelope));
  assert.ok(skill.envelope.result.skills.some(({ name }: { name: string }) => name === "draft-specs"));
  const hostSkill = run(repo.path, ["skill", "list", "--host", "agents"]);
  assert.equal(hostSkill.code, 0, JSON.stringify(hostSkill.envelope));
  assert.ok(hostSkill.envelope.result.skills.some(({ name }: { name: string }) => name === "draft-specs"));
  const split = run(repo.path, ["split", "tenet/intent.md", "requirements"]);
  assert.equal(split.code, 0, JSON.stringify(split.envelope));
  assert.equal(split.envelope.result.moved, "tenet/intent/requirements.md");
  const text = await readFile("docs/commands.md", "utf8");
  const gettingStarted = await readFile("docs/getting-started.md", "utf8");
  assert.match(text, /`tenet check` exits 1 with `TN-ONBOARD-REQUIRED` until a specification draft exists/i);
  assert.match(text, /`tenet level` without a target exits 2/i);
  assert.match(gettingStarted, /exits `4` and names the rule in human output; `tenet --json level verify` includes `TN-POLICY-RULE-DECISION`/);
  assert.match(gettingStarted, /OpenSSL must be installed and on `PATH`/);
  assert.match(gettingStarted, /`tenet level <target>`/);
  assert.match(text, /section slug \(for example `vision`, not `Vision`\)/i);
  assert.match(text, /`tenet agent check \[card\]`/);
  assert.match(text, /`tenet build --target agents-md \[--check\]`/);
  assert.match(text, /`tenet skill list \[--host <host>\]`/);
  for (const command of ["agent", "build", "skill"]) {
    assert.equal(text.split("\n").filter((line) => line.startsWith(`| \`tenet ${command}`)).length, 1, command);
  }
});

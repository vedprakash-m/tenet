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

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }) {
  const repo = await tmpRepo("quick-start-documentation");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  await repo.write("README.md", "# Fixture\n");
  repo.git(["add", "README.md"]);
  repo.git(["commit", "-qm", "fixture"]);
  assert.equal(run(repo.path, ["init", "--yes", "--offline"]).code, 0);
  return repo;
}

async function draft(repo: Awaited<ReturnType<typeof fixture>>) {
  const body = "- R-1 Retry once. {origin: asked}\n";
  const front = { tenet: { spec: 1, doc: "intent", level: "L1", version: "0.1", owner: "owner" },
    sections: { requirements: { state: "draft", digest: sectionDigest(body), flags: [] } } };
  await repo.write("tenet/intent.md", `---\n${JSON.stringify(front, null, 2)}\n---\n## Requirements\n${body}`);
}

test("[AB-1] existing quick start explains check before a draft commit", async (t) => {
  const repo = await fixture(t);
  const missing = run(repo.path, ["check"]);
  assert.equal(missing.code, 1);
  assert.deepEqual(missing.envelope.errors.map(({ code }: { code: string }) => code), ["TN-ONBOARD-REQUIRED"]);
  await draft(repo);
  assert.equal(repo.git(["status", "--porcelain", "--", "tenet/intent.md"]).trim().startsWith("??"), true);
  const draftCheck = run(repo.path, ["check"]);
  assert.equal(draftCheck.code, 0, JSON.stringify(draftCheck.envelope));
  assert.deepEqual(draftCheck.envelope.result.summary, { errors: 0, warnings: 0, advises: 0 });
  const text = await readFile("docs/quick-start/existing-repository.md", "utf8");
  assert.match(text, /check` exits 1 with `TN-ONBOARD-REQUIRED` until a specification draft\s+exists/i);
});

test("[AB-2] existing quick start explains missing and uncommitted card drafts", async (t) => {
  const repo = await fixture(t);
  assert.equal(run(repo.path, ["onboard", "--inventory-only"]).code, 0);
  const missing = run(repo.path, ["onboard", "--card"]);
  assert.equal(missing.code, 2);
  assert.equal(missing.envelope.errors[0].code, "TN-USAGE-ONBOARD");
  await draft(repo);
  const dirty = run(repo.path, ["onboard", "--card"]);
  assert.equal(dirty.code, 1);
  assert.equal(dirty.envelope.errors[0].code, "TN-SUBJ-DIRTY");
  const text = await readFile("docs/quick-start/existing-repository.md", "utf8");
  assert.match(text, /exits 2\s+with `TN-USAGE-ONBOARD` when no draft exists/i);
  assert.match(text, /exits 1 with `TN-SUBJ-DIRTY` when a draft exists but is uncommitted/i);
});

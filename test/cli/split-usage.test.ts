import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { sectionDigest } from "../../dist/specs/sections.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const cli = path.resolve("dist/cli.js");

function run(cwd: string, args: string[]) {
  const child = spawnSync(process.execPath, [cli, "--json", "--cwd", cwd, "split", ...args], {
    cwd: process.cwd(), encoding: "utf8", windowsHide: true,
  });
  return { code: child.status ?? 1, envelope: JSON.parse(child.stdout) };
}

test("[AB-1] split reports a wrong section as usage rather than internal failure", async (t) => {
  const repo = await tmpRepo("split-wrong-section");
  t.after(repo.cleanup);
  const body = "- V-1 Checkout recovers. {origin: asked}\n";
  const front = { tenet: { spec: 1, doc: "intent", level: "L0", version: "0.1", owner: "owner" },
    sections: { vision: { state: "draft", digest: sectionDigest(body), flags: [] } } };
  await repo.write("tenet/intent.md", `---\n${JSON.stringify(front, null, 2)}\n---\n## Vision\n${body}`);
  const result = run(repo.path, ["tenet/intent.md", "Vision"]);
  assert.equal(result.code, 2);
  assert.equal(result.envelope.errors[0].code, "TN-USAGE-SPLIT");
  assert.match(result.envelope.errors[0].message, /Section Vision was not found in tenet\/intent\.md/);
  assert.match(result.envelope.errors[0].fix, /tenet split --help/);
});

test("[AB-2] split reports a missing document as usage rather than internal failure", async (t) => {
  const repo = await tmpRepo("split-missing-document");
  t.after(repo.cleanup);
  const result = run(repo.path, ["tenet/missing.md", "vision"]);
  assert.equal(result.code, 2);
  assert.equal(result.envelope.errors[0].code, "TN-USAGE-SPLIT");
  assert.match(result.envelope.errors[0].message, /document tenet\/missing\.md was not found/);
  assert.match(result.envelope.errors[0].fix, /tenet split --help/);
});

test("[AB-3] split reports a path outside the repository as usage rather than internal failure", async (t) => {
  const repo = await tmpRepo("split-outside-document");
  t.after(repo.cleanup);
  const result = run(repo.path, ["../outside.md", "Alpha"]);
  assert.equal(result.code, 2);
  assert.equal(result.envelope.errors[0].code, "TN-USAGE-SPLIT");
  assert.match(result.envelope.errors[0].message, /document \.\.\/outside\.md is outside the repository/);
  assert.match(result.envelope.errors[0].fix, /tenet split --help/);
});

test("[AB-4] split reports a directory as usage rather than internal failure", async (t) => {
  const repo = await tmpRepo("split-directory-document");
  t.after(repo.cleanup);
  await repo.write("tenet/specs/subdir/placeholder.md", "# Fixture\n");
  const result = run(repo.path, ["tenet/specs/subdir", "Alpha"]);
  assert.equal(result.code, 2);
  assert.equal(result.envelope.errors[0].code, "TN-USAGE-SPLIT");
  assert.match(result.envelope.errors[0].message, /document tenet\/specs\/subdir is a directory/);
  assert.match(result.envelope.errors[0].fix, /tenet split --help/);
});

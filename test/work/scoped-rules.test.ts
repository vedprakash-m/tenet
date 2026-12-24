import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { sha256 } from "../../dist/core/hash.js";
import { workAssign } from "../../dist/work/assignments.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }, scope = "src/**") {
  const repo = await tmpRepo("cp0038-scoped-rules");
  t.after(repo.cleanup);
  await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\nchecks: {}\n");
  await repo.write("AGENTS.md", "root rules\n");
  await repo.write("src/AGENTS.md", "source rules\n");
  await repo.write("src/deep/AGENTS.md", "deep rules\n");
  await repo.write("docs/AGENTS.md", "unrelated rules\n");
  await repo.write("src/file.ts", "export const a = 1;\n");
  const target = repo.git(["hash-object", "-w", "--stdin"], "../../AGENTS.md").trim();
  repo.git(["add", "."]);
  repo.git(["update-index", "--add", "--cacheinfo", `120000,${target},src/link/AGENTS.md`]);
  repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("tenet/packets/CP-1234-test/packet.yaml",
    `id: CP-1234\ntitle: Test work\ntype: feature\nlane: quick\nstage: build\nstatus: active\nx-base-commit: ${base}\nhistory: []\n`);
  await repo.write("tenet/packets/CP-1234-test/definition.md",
    `---\nallowed_paths: [${scope}]\n---\n# Definition\n`);
  repo.git(["add", "tenet"]);
  repo.git(["commit", "-qm", "packet"]);
  return { repo, base };
}

test("[AB-3] scoped AGENTS are pinned to base, ordered root to nested, and exclude symlinks and unrelated scopes", async (t) => {
  const { repo } = await fixture(t);
  await repo.write("AGENTS.md", "changed root\n");
  await repo.write("src/AGENTS.md", "changed source\n");
  await repo.write("src/new/AGENTS.md", "untracked rule\n");
  const assigned = await workAssign("CP-1234", { step: "work" }, { cwd: repo.path });
  const rules = assigned.result.assignment.inputs.filter((item) => item.name.startsWith("scoped-rule:"));
  assert.deepEqual(rules.map(({ source }) => source), ["AGENTS.md", "src/AGENTS.md", "src/deep/AGENTS.md"]);
  assert.deepEqual(rules.map(({ hash }) => hash), ["root rules\n", "source rules\n", "deep rules\n"].map((text) => `sha256:${sha256(text)}`));
  assert.ok(rules.every(({ trust }) => trust === "repository"));
  assert.ok(assigned.findings.some(({ message }) => message.includes("src/link/AGENTS.md")));
  const repeated = await workAssign("CP-1234", { step: "work" }, { cwd: repo.path });
  assert.equal(repeated.result.digest, assigned.result.digest);
  assert.ok(repeated.findings.some(({ message }) => message.includes("src/link/AGENTS.md")));
});

test("[AB-4] exact assigned files attach only their ancestors and omitted oversized rules are named", async (t) => {
  const { repo, base } = await fixture(t, "src/file.ts");
  const assigned = await workAssign("CP-1234", { step: "work" }, { cwd: repo.path });
  assert.deepEqual(assigned.result.assignment.inputs.filter((item) => item.name.startsWith("scoped-rule:")).map(({ source }) => source), ["AGENTS.md", "src/AGENTS.md"]);
  assert.notEqual(base, repo.git(["rev-parse", "HEAD"]).trim());

  const large = await fixture(t);
  await large.repo.write("src/large/AGENTS.md", "x".repeat(17_000));
  large.repo.git(["add", "src/large/AGENTS.md"]);
  large.repo.git(["commit", "-qm", "large"]);
  const commit = large.repo.git(["rev-parse", "HEAD"]).trim();
  const packet = "tenet/packets/CP-1234-test/packet.yaml";
  const original = await import("node:fs/promises").then((fs) => fs.readFile(path.join(large.repo.path, packet), "utf8"));
  await large.repo.write(packet, original.replace(large.base, commit));
  const bounded = await workAssign("CP-1234", { step: "work" }, { cwd: large.repo.path });
  assert.ok(!bounded.result.assignment.inputs.some(({ source }) => source === "src/large/AGENTS.md"));
  assert.ok(bounded.findings.some(({ message }) => message.includes("src/large/AGENTS.md")));
});

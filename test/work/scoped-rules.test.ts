import assert from "node:assert/strict";
import { cp, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { sha256 } from "../../dist/core/hash.js";
import { workAssign } from "../../dist/work/assignments.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }, scope = "src/**",
  options: { base?: boolean; files?: Record<string, string> } = {}) {
  const repo = await tmpRepo("cp0038-scoped-rules");
  t.after(repo.cleanup);
  await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\nchecks: {}\n");
  await repo.write("AGENTS.md", "root rules\n");
  await repo.write("src/AGENTS.md", "source rules\n");
  await repo.write("src/deep/AGENTS.md", "deep rules\n");
  await repo.write("docs/AGENTS.md", "unrelated rules\n");
  await repo.write("src/file.ts", "export const a = 1;\n");
  for (const [filename, content] of Object.entries(options.files ?? {})) await repo.write(filename, content);
  const target = repo.git(["hash-object", "-w", "--stdin"], "../../AGENTS.md").trim();
  repo.git(["add", "."]);
  repo.git(["update-index", "--add", "--cacheinfo", `120000,${target},src/link/AGENTS.md`]);
  repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["branch", "-M", "main"]);
  repo.git(["update-ref", "refs/remotes/origin/main", base]);
  repo.git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  repo.git(["switch", "-qc", "feature"]);
  await repo.write("tenet/packets/CP-1234-test/packet.yaml",
    `id: CP-1234\ntitle: Test work\ntype: feature\nlane: quick\nstage: build\nstatus: active\n${options.base === false ? "" : `x-base-commit: ${base}\n`}history: []\n`);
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

  const large = await fixture(t, "src/**", { files: { "src/large/AGENTS.md": "x".repeat(17_000) } });
  const bounded = await workAssign("CP-1234", { step: "work" }, { cwd: large.repo.path });
  assert.ok(!bounded.result.assignment.inputs.some(({ source }) => source === "src/large/AGENTS.md"));
  assert.ok(bounded.findings.some(({ message }) => message.includes("src/large/AGENTS.md")));
});

test("[AB-5] absent and branch-only bases omit rules and the packet cannot move its recorded base", async (t) => {
  const missing = await fixture(t, "src/**", { base: false });
  const assigned = await workAssign("CP-1234", { step: "work" }, { cwd: missing.repo.path });
  assert.deepEqual(assigned.result.assignment.inputs.filter(({ name }) => name.startsWith("scoped-rule:")), []);
  assert.ok(assigned.findings.some(({ message, severity }) => severity === "warning" && /base commit/i.test(message)));
  const missingPacket = "tenet/packets/CP-1234-test/packet.yaml";
  const missingBytes = await import("node:fs/promises").then((fs) => fs.readFile(path.join(missing.repo.path, missingPacket), "utf8"));
  await missing.repo.write(missingPacket, missingBytes.replace("history: []", "candidate: {base: main}\nhistory: []"));
  const branch = await workAssign("CP-1234", { step: "work" }, { cwd: missing.repo.path });
  assert.deepEqual(branch.result.assignment.inputs.filter(({ name }) => name.startsWith("scoped-rule:")), []);
  assert.ok(branch.findings.some(({ message, severity }) => severity === "warning" && /base commit/i.test(message)));

  const fixed = await fixture(t);
  const packet = "tenet/packets/CP-1234-test/packet.yaml";
  await fixed.repo.write("src/AGENTS.md", "rules supplied by the change\n");
  fixed.repo.git(["add", "src/AGENTS.md"]);
  fixed.repo.git(["commit", "-qm", "change"]);
  const head = fixed.repo.git(["rev-parse", "HEAD"]).trim();
  const bytes = await import("node:fs/promises").then((fs) => fs.readFile(path.join(fixed.repo.path, packet), "utf8"));
  await fixed.repo.write(packet, bytes.replace(fixed.base, head));
  const changed = await workAssign("CP-1234", { step: "work" }, { cwd: fixed.repo.path });
  assert.deepEqual(changed.result.assignment.inputs.filter(({ name }) => name.startsWith("scoped-rule:")), []);
  assert.ok(changed.findings.some(({ message, severity }) => severity === "warning" && /ancestor/i.test(message)));
});

test("[AB-8] two similar packets and a base first committed with the change are handled independently", async (t) => {
  const { repo, base } = await fixture(t, "src/file.ts");
  const a = "tenet/packets/CP-1234-test/packet.yaml";
  const b = "tenet/packets/CP-5678-test/packet.yaml";
  const original = await import("node:fs/promises").then((fs) => fs.readFile(path.join(repo.path, a), "utf8"));
  await repo.write(b, original.replace("CP-1234", "CP-5678"));
  await repo.write("tenet/packets/CP-5678-test/definition.md", "---\nallowed_paths: [src/file.ts]\n---\n# Definition\n");
  repo.git(["add", "tenet"]);
  repo.git(["commit", "-qm", "similar packet"]);
  const assigned = await workAssign("CP-5678", { step: "work" }, { cwd: repo.path });
  assert.equal(assigned.result.assignment.inputs.find(({ source }) => source === "src/AGENTS.md")?.hash, `sha256:${sha256("source rules\n")}`);
  assert.ok(!assigned.findings.some(({ message }) => /base commit/i.test(message)));

  await repo.write("src/AGENTS.md", "own rules\n");
  repo.git(["add", "src/AGENTS.md"]);
  repo.git(["commit", "-qm", "own change"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const c = "tenet/packets/CP-9012-test/packet.yaml";
  await repo.write(c, original.replace("CP-1234", "CP-9012").replace(base, head));
  await repo.write("tenet/packets/CP-9012-test/definition.md", "---\nallowed_paths: [src/file.ts]\n---\n# Definition\n");
  repo.git(["add", "tenet"]);
  repo.git(["commit", "-qm", "first commit of moved packet"]);
  const moved = await workAssign("CP-9012", { step: "work" }, { cwd: repo.path });
  assert.deepEqual(moved.result.assignment.inputs.filter(({ name }) => name.startsWith("scoped-rule:")), []);
  assert.ok(moved.findings.some(({ message, severity }) => severity === "warning" && /ancestor/i.test(message)));
});

test("[AB-9] a missing origin HEAD uses a known default branch, otherwise warns without failing assignment", async (t) => {
  const { repo } = await fixture(t, "src/file.ts");
  repo.git(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
  repo.git(["update-ref", "-d", "refs/remotes/origin/main"]);
  const honest = await workAssign("CP-1234", { step: "work" }, { cwd: repo.path });
  assert.equal(honest.result.assignment.inputs.find(({ source }) => source === "src/AGENTS.md")?.hash, `sha256:${sha256("source rules\n")}`);
  repo.git(["update-ref", "-d", "refs/heads/main"]);
  const missing = await workAssign("CP-1234", { step: "work" }, { cwd: repo.path });
  assert.deepEqual(missing.result.assignment.inputs.filter(({ name }) => name.startsWith("scoped-rule:")), []);
  assert.equal(missing.findings.filter(({ severity }) => severity === "warning").length, 1);
  assert.match(missing.findings[0]?.message ?? "", /default branch/i);
});

test("[AB-6] literal bracket and parenthesis paths and file globs do not attach sibling rules", async (t) => {
  const repo = await fixture(t, "pages/[id]/**", { files: {
    "pages/[id]/AGENTS.md": "literal\n", "pages/[id]/page.ts": "literal\n",
    "pages/i/AGENTS.md": "sibling\n", "pages/i/page.ts": "sibling\n",
    "app/(group)/AGENTS.md": "group\n", "app/(group)/page.tsx": "group\n",
    "docs/deep/AGENTS.md": "docs\n", "docs/deep/readme.md": "docs\n",
  } });
  const packet = "tenet/packets/CP-1234-test/definition.md";
  for (const [scope, expected] of [
    ["pages/[id]/**", ["AGENTS.md", "pages/[id]/AGENTS.md"]],
    ["pages/[id]/page.ts", ["AGENTS.md", "pages/[id]/AGENTS.md"]],
    ["app/(group)/page.tsx", ["AGENTS.md", "app/(group)/AGENTS.md"]],
    ["src/*", ["AGENTS.md", "src/AGENTS.md"]],
    ["**/*.md", ["AGENTS.md", "docs/AGENTS.md", "src/AGENTS.md", "app/(group)/AGENTS.md", "docs/deep/AGENTS.md", "pages/[id]/AGENTS.md", "pages/i/AGENTS.md", "src/deep/AGENTS.md"]],
  ] as const) {
    await repo.repo.write(packet, `---\nallowed_paths: ['${scope}']\n---\n# Definition\n`);
    const assigned = await workAssign("CP-1234", { step: "work" }, { cwd: repo.repo.path });
    const names = assigned.result.assignment.inputs.filter(({ name }) => name.startsWith("scoped-rule:")).map(({ source }) => source);
    assert.deepEqual(names, expected, scope);
  }
});

test("[AB-11] missing optional rule blobs or base trees omit all scoped inputs and warn without failing assignment", async (t) => {
  for (const kind of ["blob", "tree"] as const) {
    const { repo, base } = await fixture(t, "src/file.ts");
    const id = repo.git(["rev-parse", kind === "blob" ? `${base}:src/AGENTS.md` : `${base}^{tree}`]).trim();
    await rm(path.join(repo.path, ".git", "objects", id.slice(0, 2), id.slice(2)));
    await repo.write("src/AGENTS.md", "rules from the change must not replace the missing base\n");
    const assigned = await workAssign("CP-1234", { step: "work" }, { cwd: repo.path });
    assert.deepEqual(assigned.result.assignment.inputs.filter(({ name }) => name.startsWith("scoped-rule:")), []);
    assert.equal(assigned.findings.filter(({ severity }) => severity === "warning").length, 1);
    assert.match(assigned.findings[0]?.message ?? "", /scoped rules.*git|scoped rules.*read/i);
  }
});

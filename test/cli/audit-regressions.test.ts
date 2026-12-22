import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanupTestRoot, tmpRepo } from "../helpers/tmpRepo.ts";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));

test.after(async () => {
  await cleanupTestRoot();
});

function runCli(cwd: string, ...args: string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
  envelope: { ok: boolean; errors: Array<{ code: string; message: string; fix: string }> };
} {
  const child = spawnSync(process.execPath, [cli, "--json", "--cwd", cwd, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    shell: false,
    windowsHide: true,
  });
  return {
    status: child.status,
    stdout: child.stdout,
    stderr: child.stderr,
    envelope: JSON.parse(child.stdout) as {
      ok: boolean;
      errors: Array<{ code: string; message: string; fix: string }>;
    },
  };
}

test("board --fetch without an origin remote returns TN-ENV-GIT-FAILED instead of TN-INTERNAL", async (t) => {
  const repo = await tmpRepo("audit-board-fetch");
  t.after(repo.cleanup);
  await repo.write("README.md", "# Board Fetch\n");
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "initial"]);

  assert.equal(runCli(repo.path, "init", "--yes", "--offline").status, 0);
  const fetched = runCli(repo.path, "board", "--fetch");
  assert.equal(fetched.status, 3);
  assert.equal(fetched.envelope.errors[0]?.code, "TN-ENV-GIT-FAILED");
});

test("build --target agents-md --check in an uninitialized repo returns TN-POLICY-MISSING instead of TN-INTERNAL", async (t) => {
  const repo = await tmpRepo("audit-build-uninit");
  t.after(repo.cleanup);

  const built = runCli(repo.path, "build", "--target", "agents-md", "--check");
  assert.equal(built.status, 3);
  assert.equal(built.envelope.errors[0]?.code, "TN-POLICY-MISSING");
});

test("result with a missing result file returns TN-USAGE-WORK instead of TN-INTERNAL", async (t) => {
  const repo = await tmpRepo("audit-result-missing");
  t.after(repo.cleanup);
  await repo.write("README.md", "# Result Missing\n");
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "initial"]);

  assert.equal(runCli(repo.path, "init", "--yes", "--offline").status, 0);
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "set up tenet"]);

  const packet = runCli(
    repo.path,
    "new",
    "--title",
    "Missing result",
    "--type",
    "spec",
    "--work-type",
    "spec",
    "--lane",
    "careful",
    "--base",
    repo.git(["branch", "--show-current"]).trim(),
  );
  assert.equal(packet.status, 0);

  const res = runCli(repo.path, "result", "does-not-exist.json", "--work", "CP-0001");
  assert.equal(res.status, 2);
  assert.equal(res.envelope.errors[0]?.code, "TN-USAGE-WORK");
});

async function resultRepo(name: string) {
  const repo = await tmpRepo(name);
  await repo.write("README.md", "# Result path\n");
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "initial"]);
  assert.equal(runCli(repo.path, "init", "--yes", "--offline").status, 0);
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "set up tenet"]);
  const packet = runCli(repo.path, "new", "--title", "Result path", "--type", "spec", "--work-type", "spec",
    "--lane", "careful", "--base", repo.git(["branch", "--show-current"]).trim());
  assert.equal(packet.status, 0);
  return repo;
}

test("result accepts an absolute path inside the repository instead of TN-INTERNAL", async (t) => {
  const repo = await resultRepo("audit-result-absolute");
  t.after(repo.cleanup);
  await repo.write("res.json", "{}\n");
  const res = runCli(repo.path, "result", path.join(repo.path, "res.json"), "--work", "CP-0001");
  assert.notEqual(res.envelope.errors[0]?.code, "TN-INTERNAL");
  assert.notEqual(res.envelope.errors[0]?.code, "TN-PATH-ESCAPE");
  assert.equal(res.envelope.errors[0]?.code, "TN-SCHEMA");
});

test("result with a file outside the repository returns TN-USAGE-WORK", async (t) => {
  const repo = await resultRepo("audit-result-outside");
  t.after(repo.cleanup);
  const outside = await tmpRepo("audit-result-outside-file");
  t.after(outside.cleanup);
  await outside.write("res.json", "{}\n");
  const res = runCli(repo.path, "result", path.join(outside.path, "res.json"), "--work", "CP-0001");
  assert.equal(res.status, 2);
  assert.equal(res.envelope.errors[0]?.code, "TN-USAGE-WORK");
});

test("rules refuses to loosen a rule below the active level floor instead of bricking tenet.yaml", async (t) => {
  const repo = await tmpRepo("audit-rules-loosen");
  t.after(repo.cleanup);

  assert.equal(runCli(repo.path, "init", "--yes", "--offline").status, 0);
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "initial"]);
  const beforeYaml = await readFile(path.join(repo.path, "tenet.yaml"), "utf8");

  const loosened = runCli(repo.path, "rules", "acceptance-passed", "observe");
  assert.equal(loosened.status, 4);
  assert.equal(loosened.envelope.errors[0]?.code, "TN-POLICY-LOOSEN");
  assert.equal(await readFile(path.join(repo.path, "tenet.yaml"), "utf8"), beforeYaml);

  const checkAfter = runCli(repo.path, "check");
  assert.equal(checkAfter.status, 0);
});

function writeFakeRecordsCommit(
  repoDir: string,
  files: Record<string, string>,
): string {
  const indexFile = path.join(repoDir, ".git", `records-idx-${Date.now()}`);
  const env = { ...process.env, GIT_INDEX_FILE: indexFile };
  try {
    spawnSync("git", ["read-tree", "--empty"], { cwd: repoDir, env, encoding: "utf8" });
    for (const [relPath, contents] of Object.entries(files)) {
      const hash = spawnSync("git", ["hash-object", "-w", "--stdin"], {
        cwd: repoDir,
        env,
        input: contents,
        encoding: "utf8",
      });
      assert.equal(hash.status, 0, hash.stderr);
      const up = spawnSync(
        "git",
        ["update-index", "--add", "--cacheinfo", `100644,${hash.stdout.trim()},${relPath}`],
        { cwd: repoDir, env, encoding: "utf8" },
      );
      assert.equal(up.status, 0, up.stderr);
    }
    const tree = spawnSync("git", ["write-tree"], { cwd: repoDir, env, encoding: "utf8" });
    assert.equal(tree.status, 0, tree.stderr);
    const commit = spawnSync(
      "git",
      ["commit-tree", tree.stdout.trim(), "-m", "fake records"],
      {
        cwd: repoDir,
        env: {
          ...env,
          GIT_AUTHOR_NAME: "Bot",
          GIT_AUTHOR_EMAIL: "bot@example.com",
          GIT_COMMITTER_NAME: "Bot",
          GIT_COMMITTER_EMAIL: "bot@example.com",
        },
        encoding: "utf8",
      },
    );
    assert.equal(commit.status, 0, commit.stderr);
    return commit.stdout.trim();
  } finally {
    rmSync(indexFile, { force: true });
  }
}

test("board --fetch reads proof overflow markdown cards without crashing as TN-INTERNAL", async (t) => {
  const origin = await tmpRepo("audit-board-overflow-origin");
  const seed = await tmpRepo("audit-board-overflow-seed");
  const cloneDir = mkdtempSync(path.join(os.tmpdir(), "audit-board-overflow-clone-"));
  t.after(async () => {
    rmSync(cloneDir, { recursive: true, force: true });
    await seed.cleanup();
    await origin.cleanup();
  });

  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  await seed.write("README.md", "# Overflow Card Proof\n");
  seed.git(["add", "-A"]);
  seed.git(["commit", "-qm", "initial"]);
  assert.equal(runCli(seed.path, "init", "--yes", "--offline").status, 0);
  seed.git(["add", "-A"]);
  seed.git(["commit", "-qm", "init tenet"]);
  seed.git(["remote", "add", "origin", origin.path]);
  seed.git(["push", "-u", "origin", seed.git(["branch", "--show-current"]).trim()]);

  const recordsCommit = writeFakeRecordsCommit(seed.path, {
    "proof/pr-1/latest": `${JSON.stringify({ id: "100", attempt: 1, startedAt: "2026-12-16T00:00:00Z", evaluation_id: "01TESTEVALUATION0000000000" })}\n`,
    "proof/pr-1/01TESTEVALUATION0000000000/100-1.json": `${JSON.stringify({ schema_version: 1, evaluation_id: "01TESTEVALUATION0000000000" })}\n`,
    "proof/pr-1/01TESTEVALUATION0000000000/100-1-card.md": "# Proof Card\n\nOverflow details.\n",
  });
  seed.git(["update-ref", "refs/tenet/records", recordsCommit]);
  seed.git(["push", "origin", "refs/tenet/records:refs/tenet/records"]);

  const cloned = spawnSync("git", ["clone", origin.path, cloneDir], { encoding: "utf8" });
  assert.equal(cloned.status, 0, cloned.stderr);

  const fetched = runCli(cloneDir, "board", "--fetch");
  assert.equal(fetched.status, 0, fetched.stdout + fetched.stderr);
  assert.equal(fetched.envelope.ok, true);
});

test("board --fetch reports corrupt records JSON as TN-SCHEMA instead of TN-INTERNAL", async (t) => {
  const origin = await tmpRepo("audit-board-corrupt-origin");
  const seed = await tmpRepo("audit-board-corrupt-seed");
  t.after(async () => {
    await seed.cleanup();
    await origin.cleanup();
  });

  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  await seed.write("README.md", "# Corrupt Records Proof\n");
  seed.git(["add", "-A"]);
  seed.git(["commit", "-qm", "initial"]);
  assert.equal(runCli(seed.path, "init", "--yes", "--offline").status, 0);
  seed.git(["add", "-A"]);
  seed.git(["commit", "-qm", "init tenet"]);
  seed.git(["remote", "add", "origin", origin.path]);
  seed.git(["push", "-u", "origin", seed.git(["branch", "--show-current"]).trim()]);

  const recordsCommit = writeFakeRecordsCommit(seed.path, {
    "decisions/bad.json": "{not valid json",
  });
  seed.git(["update-ref", "refs/tenet/records", recordsCommit]);
  seed.git(["push", "origin", "refs/tenet/records:refs/tenet/records"]);

  const fetched = runCli(seed.path, "board", "--fetch");
  assert.equal(fetched.status, 1);
  assert.equal(fetched.envelope.errors[0]?.code, "TN-SCHEMA");
  assert.equal(fetched.envelope.errors[0]?.file, "decisions/bad.json");
});

test("verify --record rejects non-HTTPS GITHUB_API_URL as TN-USAGE-VERIFY instead of TN-INTERNAL", async (t) => {
  const repo = await tmpRepo("audit-verify-api-url");
  const eventPath = path.join(repo.path, ".tenet-test-event.json");
  t.after(repo.cleanup);

  await repo.write("README.md", "# Verify URL\n");
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "initial"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  writeFileSync(
    eventPath,
    JSON.stringify({
      action: "completed",
      repository: { full_name: "acme/demo" },
      workflow_run: {
        id: 1,
        run_attempt: 1,
        name: "CI",
        head_sha: head,
        head_repository: { full_name: "acme/demo" },
        run_started_at: "2026-12-16T00:00:00Z",
        pull_requests: [{ number: 1 }],
      },
    }),
    "utf8",
  );

  const res = spawnSync(
    process.execPath,
    [cli, "--json", "--cwd", repo.path, "verify", "--record"],
    {
      cwd: repo.path,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: "workflow_run",
        GITHUB_REPOSITORY: "acme/demo",
        GITHUB_TOKEN: "dummy-token",
        GITHUB_API_URL: "http://127.0.0.1:9999",
      },
    },
  );
  assert.equal(res.status, 2, res.stdout + res.stderr);
  const env = JSON.parse(res.stdout) as { errors: Array<{ code: string }> };
  assert.equal(env.errors[0]?.code, "TN-USAGE-VERIFY");
});

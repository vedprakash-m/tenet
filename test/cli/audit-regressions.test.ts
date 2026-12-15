import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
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

test("rules refuses to loosen a rule below the active level floor instead of bricking tenet.yaml", async (t) => {
  const repo = await tmpRepo("audit-rules-loosen");
  t.after(repo.cleanup);
  await repo.write("README.md", "# Rules Loosen\n");
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "initial"]);

  assert.equal(runCli(repo.path, "init", "--yes", "--offline").status, 0);
  const beforeYaml = await readFile(path.join(repo.path, "tenet.yaml"), "utf8");

  const loosened = runCli(repo.path, "rules", "acceptance-passed", "observe");
  assert.equal(loosened.status, 4);
  assert.equal(loosened.envelope.errors[0]?.code, "TN-POLICY-LOOSEN");
  assert.equal(await readFile(path.join(repo.path, "tenet.yaml"), "utf8"), beforeYaml);

  const checkAfter = runCli(repo.path, "check");
  assert.equal(checkAfter.status, 0);
});

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import { run } from "../../../dist/cli.js";
import { fakeTty } from "../../helpers/fakeTty.ts";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

test("board --fetch reports unavailable records when the origin has no records ref", async (t) => {
  const repo = await tmpRepo("board-missing-records");
  const origin = `${repo.path}-origin.git`;
  t.after(repo.cleanup);
  t.after(() => rm(origin, { recursive: true, force: true }));
  await repo.write("tenet.yaml", "{}\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "Add fixture policy"]);
  repo.git(["clone", "--bare", repo.path, origin]);
  repo.git(["remote", "add", "origin", origin]);

  const io = fakeTty();
  const exit = await run(["board", "--fetch", "--json"], {
    cwd: repo.path, ...io, checkEnvironment: false,
  });
  assert.notEqual(exit, 0);
  const response = JSON.parse(io.stdout.text);
  assert.equal(response.ok, false);
  assert.equal(response.errors[0].code, "TN-ENV-GIT-FAILED");
  assert.equal(repo.git(["for-each-ref", "refs/tenet/records"]), "");
});

test("[AB-1] board --fetch refuses rewritten records and preserves the kept tip", async (t) => {
  const repo = await tmpRepo("board-rewritten-records");
  const publisher = await tmpRepo("rewritten-records-publisher");
  const origin = `${repo.path}-origin.git`;
  t.after(repo.cleanup);
  t.after(publisher.cleanup);
  t.after(() => rm(origin, { recursive: true, force: true }));

  await repo.write("tenet.yaml", "{}\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "Fixture policy"]);
  publisher.git(["commit", "--allow-empty", "-qm", "Common history"]);
  const common = publisher.git(["rev-parse", "HEAD"]).trim();
  publisher.git(["commit", "--allow-empty", "-qm", "Published records"]);
  const kept = publisher.git(["rev-parse", "HEAD"]).trim();
  publisher.git(["clone", "--bare", publisher.path, origin]);
  publisher.git(["remote", "add", "origin", origin]);
  repo.git(["remote", "add", "origin", origin]);
  publisher.git(["push", "origin", "HEAD:refs/tenet/records"]);
  repo.git(["fetch", "origin", "refs/tenet/records:refs/tenet/records"]);

  publisher.git(["checkout", "--detach", common]);
  publisher.git(["commit", "--allow-empty", "-qm", "Rewritten records"]);
  publisher.git(["push", "origin", "+HEAD:refs/tenet/records"]);

  const io = fakeTty();
  const exit = await run(["board", "--fetch", "--json"], {
    cwd: repo.path, ...io, checkEnvironment: false,
  });
  assert.equal(exit, 3);
  const response = JSON.parse(io.stdout.text);
  assert.equal(response.ok, false);
  assert.equal(response.errors[0].code, "TN-ENV-GIT-FAILED");
  assert.match(response.errors[0].message, /Incoming records do not descend from the kept revision/);
  assert.equal(repo.git(["rev-parse", "refs/tenet/records"]).trim(), kept);
  assert.equal(repo.git(["for-each-ref", "--format=%(refname)", "refs/tenet/staging/read-*"]), "");
});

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

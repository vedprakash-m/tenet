import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { GitEvidence } from "../../dist/verify/evidence.js";
import { GitRecords, recordForgeEvent, recordsFiles } from "../../dist/verify/records.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

test("recorder stores retain existing blobs after the checkout fetches with a blob filter", async (t) => {
  const origin = await tmpRepo("recorder-partial-origin");
  const seed = await tmpRepo("recorder-partial-seed");
  const checkout = await tmpRepo("recorder-partial-checkout");
  t.after(async () => {
    await checkout.cleanup();
    await seed.cleanup();
    await origin.cleanup();
  });
  origin.git(["config", "uploadpack.allowFilter", "true"]);
  origin.git(["config", "uploadpack.allowAnySHA1InWant", "true"]);
  origin.git(["commit", "--allow-empty", "-qm", "base"]);
  const remote = pathToFileURL(origin.path).href;
  seed.git(["remote", "add", "origin", remote]);
  for (const Store of [GitRecords, GitEvidence]) {
    const store = new Store(seed.path);
    const empty = await store.read([]);
    assert.equal(await store.write(empty, { "first.json": JSON.stringify(Store.name) }, "first"), true);
  }
  checkout.git(["clone", "--depth=1", "--no-tags", remote, "runner"]);
  const runner = checkout.path + "/runner";
  checkout.git(["-C", runner, "fetch", "--filter=blob:none", "origin", "HEAD"]);
  assert.equal(checkout.git(["-C", runner, "config", "remote.origin.partialclonefilter"]).trim(), "blob:none");
  for (const Store of [GitRecords, GitEvidence]) {
    const store = new Store(runner);
    const snapshot = await store.read([]);
    assert.ok(snapshot.tip);
    const objects = checkout.git(["-C", runner, "rev-list", "--objects", "--missing=print", snapshot.tip]);
    assert.match(objects, /^\?[a-f0-9]{40,64}$/m, "the old blob is promised by the remote");
    assert.equal(await store.write(snapshot, { "second.json": "{\"second\":true}" }, "second"), true);
    const kept = await store.read(["first.json", "second.json"]);
    assert.deepEqual(kept.files, { "first.json": JSON.stringify(Store.name), "second.json": "{\"second\":true}" });
  }
});

test("recorder stores explain a rejected push on stderr and leave the existing tips intact", async (t) => {
  const origin = await tmpRepo("recorder-write-origin");
  const checkout = await tmpRepo("recorder-write-checkout");
  t.after(async () => {
    await checkout.cleanup();
    await origin.cleanup();
  });
  checkout.git(["remote", "add", "origin", origin.path]);

  const run = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { GitRecords } from ${JSON.stringify(new URL("../../dist/verify/records.js", import.meta.url).href)};
    import { GitEvidence } from ${JSON.stringify(new URL("../../dist/verify/evidence.js", import.meta.url).href)};
    for (const store of [new GitRecords(process.cwd()), new GitEvidence(process.cwd())]) {
      const absent = await store.read(["first.json"]);
      const first = await store.write(absent, { "first.json": "{}" }, "first");
      const rejected = await store.write(absent, { "stale.json": "{}" }, "stale");
      const kept = await store.read(["first.json", "stale.json"]);
      console.log(JSON.stringify({ first, rejected, files: kept.files }));
    }
  `], { cwd: checkout.path, encoding: "utf8", windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line)), [
    { first: true, rejected: false, files: { "first.json": "{}" } },
    { first: true, rejected: false, files: { "first.json": "{}" } },
  ]);
  assert.match(run.stderr, /refs\/tenet\/records[^\r\n]*stale info/);
  assert.match(run.stderr, /refs\/tenet\/evidence[^\r\n]*stale info/);
});

test("records readers throw structured TN-SCHEMA findings on corrupt latest and forge event JSON", async () => {
  assert.throws(
    () =>
      recordsFiles(
        {
          work: "pr-1",
          run: { id: "100", attempt: 1 },
          startedAt: "2026-12-16T00:00:00Z",
          at: "2026-12-16T00:01:00Z",
          card: {
            schema_version: 1,
            evaluation_id: "01TESTEVALUATION0000000000",
            work: "pr-1",
            subject: {
              target: "refs/heads/main",
              base: "a".repeat(40),
              head: "b".repeat(40),
              tested_commit: "b".repeat(40),
              kind: "head",
            },
            level: "observe",
            conclusion: "success",
            gates: [],
            rules: [],
            summary: "ok",
            created_at: "2026-12-16T00:01:00Z",
          } as never,
        },
        { tip: "c".repeat(40), files: { "proof/pr-1/latest": "{corrupt latest" } },
      ),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      (error as { code?: string; file?: string }).code === "TN-SCHEMA" &&
      (error as { file?: string }).file === "proof/pr-1/latest",
  );

  await assert.rejects(
    () =>
      recordForgeEvent({
        delivery: {
          delivery: "d-1",
          attempt: 1,
          repository: "acme/demo",
          pr: 1,
          action: "ready_for_review",
          head_sha: "b".repeat(40),
          at: "2026-12-16T00:00:00Z",
        },
        pack: { stations: ["define", "build"] },
        store: {
          readForge: async () => ({
            tip: "c".repeat(40),
            files: {
              "works/pr-1/events/01AAAAAAAAAAAAAAAAAAAAAAAA.json": "{corrupt event",
            },
          }),
          write: async () => true,
        },
        now: () => new Date("2026-12-16T00:00:00Z"),
      }),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      (error as { code?: string; file?: string }).code === "TN-SCHEMA" &&
      (error as { file?: string }).file === "works/pr-1/events/01AAAAAAAAAAAAAAAAAAAAAAAA.json",
  );
});

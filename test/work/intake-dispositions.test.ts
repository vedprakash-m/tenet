import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { tmpRepo, type TemporaryRepository } from "../helpers/tmpRepo.ts";

const cli = path.resolve("dist/cli.js");
const later = "2027-01-01T00:00:00Z";

function run(repo: TemporaryRepository, args: string[]) {
  const child = spawnSync(process.execPath, [cli, "--json", "--cwd", repo.path, ...args], { encoding: "utf8", windowsHide: true });
  return { code: child.status, ...JSON.parse(child.stdout) as { result: any; errors: Array<{ code: string; message: string }> } };
}

async function project(t: { after: (hook: () => Promise<void>) => void }, origin: string | null = "https://github.com/acme/app.git") {
  const repo = await tmpRepo("intake");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  await repo.write("tenet.yaml", 'standard: "0.1.0"\nlevel: observe\n');
  repo.git(["add", "tenet.yaml"]);
  repo.git(["commit", "-qm", "fixture"]);
  repo.git(["branch", "-M", "main"]);
  if (origin) {
    repo.git(["remote", "add", "origin", origin]);
    repo.git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/main"]);
  }
  return repo;
}

function intake(repo: TemporaryRepository, source: string, disposition: string, ...rest: string[]) {
  return run(repo, ["intake", "--source", source, "--disposition", disposition, "--reason", `because ${disposition}`, ...rest]);
}
const show = (repo: TemporaryRepository, source: string) => run(repo, ["intake", "--source", source, "--show"]);
const create = (repo: TemporaryRepository, title: string, ...rest: string[]) =>
  run(repo, ["new", "--title", title, "--type", "feature", "--work-type", "feature", "--base", "main", ...rest]);

async function eventFiles(repo: TemporaryRepository, request: string): Promise<string[]> {
  return readdir(path.join(repo.path, "tenet", "intake", request.slice(7), "events")).catch(() => []);
}
function commit(repo: TemporaryRepository, message: string) {
  repo.git(["add", "-A", "tenet"]);
  repo.git(["commit", "-qm", message]);
}
/** Commit the records and put them on the default branch. */
function publish(repo: TemporaryRepository) {
  commit(repo, "records");
  if (repo.git(["branch", "--show-current"]).trim() !== "main") repo.git(["branch", "-f", "main", "HEAD"]);
}

test("deferred-before-packet: a request is recorded without any work and is read back", async (t) => {
  const repo = await project(t);
  const before = show(repo, "ticket/1");
  assert.equal(before.code, 0, JSON.stringify(before));
  assert.deepEqual(Object.keys(before.result).sort(), ["effective", "heads", "request", "state"]);
  assert.match(before.result.request, /^sha256:[a-f0-9]{64}$/);
  assert.equal(before.result.state, "unknown");
  assert.equal(before.result.effective, null);
  assert.deepEqual(before.result.heads, []);

  const written = intake(repo, "ticket/1", "deferred", "--review-after", later);
  assert.equal(written.code, 0, JSON.stringify(written));
  assert.equal(written.result.state, "pending");
  assert.equal(written.result.effective, null);
  assert.equal(written.result.draft.disposition, "deferred");
  assert.equal(show(repo, "ticket/1").result.draft.disposition, "deferred");
  publish(repo);
  const read = show(repo, "ticket/1");
  assert.equal(read.result.draft, undefined);
  assert.equal(read.result.request, before.result.request);
  assert.equal(read.result.state, "deferred");
  assert.equal(read.result.effective.data.review_after, later);
  assert.equal(read.result.effective.by, "Fixture Owner");
  assert.deepEqual(read.result.effective.prev, []);
  const [name, ...others] = await eventFiles(repo, read.result.request);
  assert.equal(others.length, 0);
  const event = JSON.parse(await readFile(path.join(repo.path, "tenet", "intake", read.result.request.slice(7), "events", name!), "utf8"));
  assert.equal(event.type, "intake.disposition");
  assert.deepEqual(Object.keys(event.data).sort(), ["disposition", "reason", "request", "review_after", "source"]);
  assert.equal(await readdir(path.join(repo.path, "tenet", "packets")).catch(() => "none"), "none");
});

test("the request identity follows the repository and source, and needs a repository identity", async (t) => {
  const one = await project(t);
  const two = await project(t, "git@github.com:acme/app.git");
  const other = await project(t, "https://github.com/acme/other.git");
  const id = (repo: TemporaryRepository, source: string) => show(repo, source).result.request;
  assert.equal(id(one, "ticket/1"), id(two, "ticket/1"));
  assert.notEqual(id(one, "ticket/1"), id(other, "ticket/1"));
  assert.notEqual(id(one, "ticket/1"), id(one, "ticket/2"));

  const none = await project(t, null);
  const refused = intake(none, "ticket/1", "rejected");
  assert.equal(refused.code, 2, JSON.stringify(refused));
  assert.match(refused.errors[0]!.message, /repository identity/);
});

test("unsafe or misplaced values are refused and nothing is written", async (t) => {
  const repo = await project(t);
  const cases: string[][] = [
    ["--source", "https://user:pw@example.invalid/1", "--disposition", "rejected", "--reason", "no"],
    ["--source", "ghp_abcdefghijklmnop", "--disposition", "rejected", "--reason", "no"],
    ["--source", "two words", "--disposition", "rejected", "--reason", "no"],
    ["--source", "ticket/1", "--disposition", "rejected", "--reason", "line one\nline two"],
    ["--source", "ticket/1", "--disposition", "rejected", "--reason", "password=hunter2"],
    ["--source", "ticket/1", "--disposition", "rejected", "--reason", "x".repeat(257)],
    ["--source", "ticket/1", "--disposition", "rejected"],
    ["--source", "ticket/1", "--disposition", "maybe", "--reason", "no"],
    ["--source", "ticket/1", "--disposition", "rejected", "--reason", "no", "--work", "CP-0001"],
    ["--source", "ticket/1", "--disposition", "deferred", "--reason", "no"],
    ["--source", "ticket/1", "--disposition", "deferred", "--reason", "no", "--review-after", "tomorrow"],
    ["--source", "ticket/1", "--disposition", "deferred", "--reason", "no", "--review-after", "2027-02-30T00:00:00Z"],
    ["--source", "ticket/1", "--disposition", "linked", "--reason", "no"],
    ["--source", "ticket/1", "--disposition", "linked", "--reason", "no", "--work", "CP-0009"],
    ["--source", "ticket/1", "--disposition", "already-resolved", "--reason", "no"],
    ["--source", "ticket/1", "--disposition", "already-resolved", "--reason", "no", "--work", "CP-0001", "--resolution", "pr/4"],
    ["--source", "ticket/1", "--show", "--reason", "no"],
  ];
  for (const args of cases) {
    const refused = run(repo, ["intake", ...args]);
    assert.equal(refused.code, 2, `${args.join(" ")}: ${JSON.stringify(refused)}`);
    assert.equal(refused.errors[0]!.code, "TN-USAGE-WORK", args.join(" "));
  }
  assert.equal(await readdir(path.join(repo.path, "tenet")).catch(() => "none"), "none");
  // Ordinary words that only name a credential are not a credential.
  assert.equal(run(repo, ["intake", "--source", "ticket/1", "--disposition", "rejected", "--reason", "the token refresh page is gone"]).code, 0);
});

test("reject-with-no-work: redelivery adds nothing and a change names what it replaces", async (t) => {
  const repo = await project(t);
  const first = intake(repo, "ticket/1", "rejected");
  assert.equal(first.result.draft.disposition, "rejected", JSON.stringify(first));
  const again = intake(repo, "ticket/1", "rejected");
  assert.equal(again.code, 0, JSON.stringify(again));
  assert.equal(again.errors[0]!.code, "TN-WORK-DUPLICATE");
  assert.equal((await eventFiles(repo, first.result.request)).length, 1);

  const silent = intake(repo, "ticket/1", "deferred", "--review-after", later);
  assert.equal(silent.code, 2, JSON.stringify(silent));
  assert.match(silent.errors[0]!.message, /--supersedes/);
  const head = first.result.heads[0];
  const replaced = intake(repo, "ticket/1", "deferred", "--review-after", later, "--supersedes", head);
  assert.equal(replaced.result.draft.disposition, "deferred", JSON.stringify(replaced));
  publish(repo);
  assert.deepEqual(show(repo, "ticket/1").result.effective.prev, [head]);
  assert.equal((await eventFiles(repo, first.result.request)).length, 2);
  const redelivered = intake(repo, "ticket/1", "deferred", "--review-after", later, "--supersedes", head);
  assert.equal(redelivered.errors[0]!.code, "TN-WORK-DUPLICATE");
  assert.equal(intake(repo, "ticket/1", "rejected", "--supersedes", head).code, 2, "a replaced event is not a head");
  assert.equal((await eventFiles(repo, first.result.request)).length, 2);
});

test("existing-work-link and resolved-reference", async (t) => {
  const repo = await project(t);
  assert.equal(create(repo, "Existing change").code, 0);
  const linked = intake(repo, "ticket/1", "linked", "--work", "CP-0001");
  assert.equal(linked.result.draft.disposition, "linked", JSON.stringify(linked));
  const resolved = intake(repo, "ticket/2", "already-resolved", "--resolution", "release/0.4.5");
  assert.equal(resolved.code, 0, JSON.stringify(resolved));
  const byWork = intake(repo, "ticket/3", "already-resolved", "--work", "CP-0001");
  assert.equal(byWork.code, 0, JSON.stringify(byWork));
  publish(repo);
  assert.equal(show(repo, "ticket/1").result.effective.data.work, "CP-0001");
  assert.equal(show(repo, "ticket/1").result.effective.data.work_created_event, undefined);
  assert.equal(show(repo, "ticket/2").result.effective.data.resolution, "release/0.4.5");
  assert.equal(show(repo, "ticket/3").result.state, "already-resolved");
});

test("admission is pending until the named creation exists, then links it", async (t) => {
  const repo = await project(t);
  const request = show(repo, "ticket/1").result.request as string;
  const early = intake(repo, "ticket/1", "admitted", "--work", "CP-0001");
  assert.equal(early.code, 0, JSON.stringify(early));
  assert.equal(early.result.state, "pending");
  assert.equal(early.result.effective, null);
  assert.deepEqual(await eventFiles(repo, request), []);

  const made = create(repo, "Admitted change", "--request", request);
  assert.equal(made.code, 0, JSON.stringify(made));
  assert.equal(made.result.work.alias, "CP-0001");
  assert.equal(show(repo, "ticket/1").result.state, "pending", "the creation alone admits nothing");

  const admitted = intake(repo, "ticket/1", "admitted", "--work", "CP-0001");
  assert.equal(admitted.result.draft.disposition, "admitted", JSON.stringify(admitted));

  commit(repo, "admitted");
  repo.git(["switch", "-q", "main"]);
  const elsewhere = show(repo, "ticket/1");
  assert.equal(elsewhere.result.state, "pending", "the work exists on its branch; the decision is not merged");
  assert.equal(elsewhere.result.effective, null);
  repo.git(["merge", "-q", "--no-ff", "--no-edit", "tenet/CP-0001-admitted-change"]);
  const merged = show(repo, "ticket/1");
  assert.equal(merged.result.state, "admitted", "reopening keeps the link");
  assert.equal(merged.result.effective.data.work, "CP-0001");
  assert.equal(merged.result.effective.data.work_created_event, made.result.work.id);
});

test("only the work made for a request can be admitted, and only once", async (t) => {
  const repo = await project(t);
  const request = show(repo, "ticket/1").result.request as string;
  assert.equal(create(repo, "Unrelated change").code, 0);
  const wrong = intake(repo, "ticket/1", "admitted", "--work", "CP-0001");
  assert.equal(wrong.code, 2, JSON.stringify(wrong));
  assert.match(wrong.errors[0]!.message, /only be linked/);
  commit(repo, "unrelated");
  repo.git(["switch", "-q", "main"]);
  const made = create(repo, "Admitted change", "--request", request);
  assert.equal(made.code, 0, JSON.stringify(made));
  const second = create(repo, "Another name for it", "--request", request);
  assert.equal(second.result.work.alias, made.result.work.alias, JSON.stringify(second));
  assert.equal(second.errors[0]!.code, "TN-WORK-DUPLICATE");
  assert.equal((await readdir(path.join(repo.path, "tenet", "packets"))).length, 1);
});

test("a request needs a packet: quick lane and a malformed request id are refused", async (t) => {
  const repo = await project(t);
  const request = show(repo, "ticket/1").result.request as string;
  assert.equal(create(repo, "Quick change", "--request", request, "--lane", "quick").code, 2);
  assert.equal(create(repo, "Bad id", "--request", "ticket/1").code, 2);
});

test("a disposition recorded and not yet committed does not block new work", async (t) => {
  const repo = await project(t);
  assert.equal(intake(repo, "ticket/1", "deferred", "--review-after", later).code, 0);
  const made = create(repo, "Unrelated change");
  assert.equal(made.code, 0, JSON.stringify(made));
  await repo.write("tenet/intake/notes.txt", "not a record\n");
  assert.equal(create(repo, "Second change").errors[0]!.code, "TN-WORK-STALE", "other untracked files still count");
});

test("retry-partial-admission: a lost packet is written again under the same identity", async (t) => {
  const repo = await project(t);
  const request = show(repo, "ticket/1").result.request as string;
  const made = create(repo, "Admitted change", "--request", request);
  assert.equal(made.code, 0, JSON.stringify(made));
  await rm(path.join(repo.path, "tenet", "packets"), { recursive: true });
  const retried = create(repo, "Admitted change", "--request", request);
  assert.equal(retried.code, 0, JSON.stringify(retried));
  assert.equal(retried.result.work.alias, "CP-0001");
  assert.equal(retried.result.work.id, made.result.work.id);
  assert.equal((await readdir(path.join(repo.path, "tenet", "packets"))).length, 1);
});

test("deleted work leaves an admission pending", async (t) => {
  const repo = await project(t);
  const request = show(repo, "ticket/1").result.request as string;
  assert.equal(create(repo, "Admitted change", "--request", request).code, 0);
  assert.equal(intake(repo, "ticket/1", "admitted", "--work", "CP-0001").code, 0);
  repo.git(["add", "tenet/intake"]);
  repo.git(["commit", "-qm", "decision only"]);
  repo.git(["branch", "-f", "main", "HEAD"]);
  assert.equal(show(repo, "ticket/1").result.state, "admitted");
  await rm(path.join(repo.path, "tenet", "packets"), { recursive: true });
  const read = show(repo, "ticket/1");
  assert.equal(read.result.state, "pending", JSON.stringify(read));
  assert.equal(read.result.effective, null);
  assert.equal(read.result.heads.length, 1);
});

test("concurrent-dispositions conflict until one entry names every head", async (t) => {
  const repo = await project(t);
  repo.git(["switch", "-qc", "one"]);
  const first = intake(repo, "ticket/1", "rejected");
  commit(repo, "one");
  repo.git(["switch", "-qc", "two", "main"]);
  const second = intake(repo, "ticket/1", "deferred", "--review-after", later);
  commit(repo, "two");
  repo.git(["merge", "-q", "--no-edit", "one"]);
  const read = show(repo, "ticket/1");
  assert.equal(read.result.state, "conflict", JSON.stringify(read));
  assert.equal(read.result.effective, null);
  const heads = [first.result.heads[0], second.result.heads[0]].sort();
  assert.deepEqual(read.result.heads, heads);
  assert.equal(intake(repo, "ticket/1", "rejected", "--supersedes", heads[0]!).code, 2);
  const settled = intake(repo, "ticket/1", "rejected", "--supersedes", ...heads);
  assert.equal(settled.result.draft.disposition, "rejected", JSON.stringify(settled));
  publish(repo);
  const after = show(repo, "ticket/1");
  assert.equal(after.result.state, "rejected", JSON.stringify(after));
  assert.deepEqual([...after.result.effective.prev].sort(), heads);
});

test("a lookalike of an earlier decision is not a repeat", async (t) => {
  const repo = await project(t);
  const deferred = intake(repo, "ticket/1", "deferred", "--review-after", later);
  const rejected = intake(repo, "ticket/1", "rejected", "--supersedes", deferred.result.heads[0]);
  assert.equal(rejected.code, 0, JSON.stringify(rejected));
  const lookalike = intake(repo, "ticket/1", "deferred", "--review-after", later);
  assert.equal(lookalike.code, 2, JSON.stringify(lookalike));
  assert.match(lookalike.errors[0]!.message, new RegExp("--supersedes " + rejected.result.heads[0]));
  const retried = intake(repo, "ticket/1", "rejected");
  assert.equal(retried.errors[0]!.code, "TN-WORK-DUPLICATE", "a retry of the current head adds nothing");
  assert.equal((await eventFiles(repo, deferred.result.request)).length, 2);
});

test("two working copies: a decision counts on the default branch, and two first decisions conflict", async (t) => {
  const repo = await project(t);
  const trees = ["one", "two"].map((branch) => ({ branch, path: `${repo.path}-${branch}` }));
  for (const tree of trees) repo.git(["worktree", "add", "-q", "-b", tree.branch, tree.path, "main"]);
  t.after(async () => {
    for (const tree of trees) await rm(tree.path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const [one, two] = trees.map((tree): TemporaryRepository => ({
    ...repo, path: tree.path, git: (args) => repo.git(["-C", tree.path, ...args]),
  })) as [TemporaryRepository, TemporaryRepository];

  const first = intake(one, "ticket/1", "rejected");
  const second = intake(two, "ticket/1", "deferred", "--review-after", later);
  assert.equal(second.code, 0, JSON.stringify(second));
  commit(one, "one");
  commit(two, "two");
  assert.equal(show(two, "ticket/1").result.draft.disposition, "deferred");

  repo.git(["merge", "-q", "--no-edit", "one"]);
  const stale = show(two, "ticket/1");
  assert.equal(stale.result.state, "rejected", "a stale draft does not hide the merged decision");
  assert.equal(stale.result.effective.id, first.result.heads[0]);
  assert.deepEqual(stale.result.draft, { id: second.result.heads[0], disposition: "deferred", conflicts: true });
  repo.git(["merge", "-q", "--no-edit", "two"]);
  const heads = [first.result.heads[0], second.result.heads[0]].sort();
  const read = show(one, "ticket/1");
  assert.equal(read.result.state, "conflict", JSON.stringify(read));
  assert.deepEqual(read.result.heads, heads);
  const lone = intake(one, "ticket/1", "rejected");
  assert.equal(lone.code, 2, JSON.stringify(lone));
  assert.match(lone.errors[0]!.message, new RegExp("--supersedes " + heads.join(" ")));

  const settled = intake(one, "ticket/1", "linked", "--work", "CP-0001", "--supersedes", ...heads);
  assert.equal(settled.code, 2, "linked still needs real work");
  const decided = intake(one, "ticket/1", "already-resolved", "--resolution", "release/1", "--supersedes", ...heads);
  assert.equal(decided.result.state, "conflict", "the default branch still holds both until the merge");
  assert.equal(decided.result.draft.disposition, "already-resolved", JSON.stringify(decided));
  commit(one, "settled");
  repo.git(["merge", "-q", "--no-edit", "one"]);
  assert.equal(show(two, "ticket/1").result.state, "already-resolved");

  const merged = show(two, "ticket/1").result.heads[0];
  const replacement = intake(two, "ticket/1", "rejected", "--supersedes", merged);
  assert.equal(replacement.result.state, "already-resolved", "a merged decision stands until its replacement is merged");
  assert.equal(replacement.result.draft.disposition, "rejected", JSON.stringify(replacement));
});

test("an unresolved default branch is reported, never guessed", async (t) => {
  const repo = await project(t);
  assert.equal(intake(repo, "ticket/1", "rejected").code, 0);
  commit(repo, "records");
  assert.equal(show(repo, "ticket/1").result.state, "rejected");

  repo.git(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
  for (const branch of ["main", "trunk"]) {
    if (branch === "trunk") repo.git(["branch", "-M", "trunk"]);
    const read = show(repo, "ticket/1");
    assert.equal(read.code, 0, JSON.stringify(read));
    assert.equal(read.result.state, "unknown", branch);
    assert.equal(read.result.effective, null);
    assert.equal(read.result.draft, undefined, "a committed event is not called a draft");
    assert.equal(read.result.default_branch, "unknown");
    assert.equal(read.result.heads.length, 1);
  }
  const human = spawnSync(process.execPath, [cli, "--cwd", repo.path, "intake", "--source", "ticket/1", "--show"],
    { encoding: "utf8", windowsHide: true });
  assert.match(human.stdout, /default branch is not known here.*git remote set-head origin/);
  assert.doesNotMatch(human.stdout, /draft/);

  repo.git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/trunk"]);
  assert.equal(show(repo, "ticket/1").result.state, "rejected");
});

test("a changed repository address is said, not shown as unrecorded", async (t) => {
  const repo = await project(t);
  const first = intake(repo, "ticket/1", "rejected");
  assert.equal(first.code, 0);
  commit(repo, "records");
  repo.git(["remote", "set-url", "origin", "https://github.com/acme/renamed.git"]);

  const read = show(repo, "ticket/1");
  assert.equal(read.result.state, "unknown");
  assert.deepEqual(read.result.other_requests, [first.result.request]);
  const human = spawnSync(process.execPath, [cli, "--cwd", repo.path, "intake", "--source", "ticket/1", "--show"],
    { encoding: "utf8", windowsHide: true });
  assert.match(human.stdout, /a decision for this source exists under another request ID; the repository address may have changed/);
  assert.equal(show(repo, "ticket/2").result.other_requests, undefined, "another source is not warned about");
});

test("writing under a changed address warns and still records", async (t) => {
  const repo = await project(t);
  const first = intake(repo, "ticket/1", "rejected");
  commit(repo, "records");
  repo.git(["remote", "set-url", "origin", "https://github.com/acme/renamed.git"]);

  const second = intake(repo, "ticket/1", "rejected");
  assert.equal(second.code, 0, JSON.stringify(second));
  assert.equal(second.result.events.length, 1, "a warning refuses nothing");
  assert.deepEqual(second.result.other_requests, [first.result.request]);
});

test("the earlier request ID is still named after the new one has events", async (t) => {
  const repo = await project(t);
  const first = intake(repo, "ticket/1", "rejected");
  commit(repo, "records");
  repo.git(["remote", "set-url", "origin", "https://github.com/acme/renamed.git"]);
  intake(repo, "ticket/1", "rejected");
  commit(repo, "records again");

  const read = show(repo, "ticket/1");
  assert.equal(read.result.state, "rejected");
  assert.deepEqual(read.result.other_requests, [first.result.request]);
});

test("deliveries running together record one event", async (t) => {
  const repo = await project(t);
  const deliveries = Array.from({ length: 4 }, () => new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, [cli, "--json", "--cwd", repo.path, "intake", "--source", "ticket/1",
      "--disposition", "rejected", "--reason", "same delivery"], { stdio: "ignore", windowsHide: true });
    child.on("close", resolve);
  }));
  assert.deepEqual(await Promise.all(deliveries), [0, 0, 0, 0]);
  assert.equal((await eventFiles(repo, show(repo, "ticket/1").result.request)).length, 1);
});

test("a damaged request record is reported, not ignored", async (t) => {
  const repo = await project(t);
  const written = intake(repo, "ticket/1", "rejected");
  const folder = path.join("tenet", "intake", written.result.request.slice(7), "events");
  await repo.write(path.join(folder, "01H00000000000000000000000.json"), "{}\n");
  const read = show(repo, "ticket/1");
  assert.notEqual(read.code, 0);
  assert.equal(read.errors[0]!.code, "TN-SCHEMA");
});

test("without a request, new work writes no request data and keeps no link", async (t) => {
  const repo = await project(t);
  const made = create(repo, "Plain change");
  assert.equal(made.code, 0, JSON.stringify(made));
  assert.deepEqual(Object.keys(made.result).sort(), ["branch", "events", "next", "work"]);
  const folder = path.join(repo.path, "tenet", "packets", "CP-0001-plain-change", "events");
  const [name] = await readdir(folder);
  const event = JSON.parse(await readFile(path.join(folder, name!), "utf8"));
  assert.deepEqual(Object.keys(event.data).sort(), ["lane", "station", "type", "work_type"]);
  assert.equal(await readdir(path.join(repo.path, ".git", "tenet", "intake")).catch(() => "none"), "none");
  assert.equal(await readdir(path.join(repo.path, "tenet", "intake")).catch(() => "none"), "none");
});

test("the human report says what happened in plain words", async (t) => {
  const repo = await project(t);
  const human = (args: string[]) => spawnSync(process.execPath, [cli, "--cwd", repo.path, "intake", "--source", "ticket/1", ...args],
    { encoding: "utf8", windowsHide: true });
  const pending = human(["--disposition", "admitted", "--reason", "wanted", "--work", "CP-0001"]);
  assert.equal(pending.status, 0, pending.stderr);
  assert.match(pending.stdout, /pending/);
  assert.match(pending.stdout, /Nothing was recorded/);
  assert.match(pending.stdout, /tenet new --request sha256:/);
  const done = human(["--disposition", "rejected", "--reason", "not wanted"]);
  assert.match(done.stdout, /draft rejected .*until it is merged into the default branch/);
  assert.doesNotMatch(done.stdout, /Nothing was recorded/);
  const help = spawnSync(process.execPath, [cli, "intake", "--help"], { encoding: "utf8", windowsHide: true });
  assert.match(help.stdout, /--supersedes/);
});

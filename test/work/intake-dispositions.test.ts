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
  if (origin) repo.git(["remote", "add", "origin", origin]);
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
  assert.equal(written.result.state, "deferred");
  const read = show(repo, "ticket/1");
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
  assert.equal(first.result.state, "rejected", JSON.stringify(first));
  const again = intake(repo, "ticket/1", "rejected");
  assert.equal(again.code, 0, JSON.stringify(again));
  assert.equal(again.errors[0]!.code, "TN-WORK-DUPLICATE");
  assert.equal((await eventFiles(repo, first.result.request)).length, 1);

  const silent = intake(repo, "ticket/1", "deferred", "--review-after", later);
  assert.equal(silent.code, 2, JSON.stringify(silent));
  assert.match(silent.errors[0]!.message, /--supersedes/);
  const head = first.result.effective.id;
  const replaced = intake(repo, "ticket/1", "deferred", "--review-after", later, "--supersedes", head);
  assert.equal(replaced.result.state, "deferred", JSON.stringify(replaced));
  assert.deepEqual(replaced.result.effective.prev, [head]);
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
  assert.equal(linked.result.state, "linked", JSON.stringify(linked));
  assert.equal(linked.result.effective.data.work, "CP-0001");
  assert.equal(linked.result.effective.data.work_created_event, undefined);
  const resolved = intake(repo, "ticket/2", "already-resolved", "--resolution", "release/0.4.5");
  assert.equal(resolved.result.effective.data.resolution, "release/0.4.5", JSON.stringify(resolved));
  const byWork = intake(repo, "ticket/3", "already-resolved", "--work", "CP-0001");
  assert.equal(byWork.result.state, "already-resolved", JSON.stringify(byWork));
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
  assert.equal(admitted.result.state, "admitted", JSON.stringify(admitted));
  assert.equal(admitted.result.effective.data.work, "CP-0001");
  assert.equal(admitted.result.effective.data.work_created_event, made.result.work.id);

  commit(repo, "admitted");
  repo.git(["switch", "-q", "main"]);
  const elsewhere = show(repo, "ticket/1");
  assert.equal(elsewhere.result.state, "pending", "the work exists on its branch; this tree holds no disposition");
  repo.git(["merge", "-q", "--no-ff", "--no-edit", "tenet/CP-0001-admitted-change"]);
  assert.equal(show(repo, "ticket/1").result.state, "admitted", "reopening keeps the link");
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
  assert.equal(intake(repo, "ticket/1", "admitted", "--work", "CP-0001").result.state, "admitted");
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
  const heads = [first.result.effective.id, second.result.effective.id].sort();
  assert.deepEqual(read.result.heads, heads);
  assert.equal(intake(repo, "ticket/1", "rejected", "--supersedes", heads[0]!).code, 2);
  const settled = intake(repo, "ticket/1", "rejected", "--supersedes", ...heads);
  assert.equal(settled.result.state, "rejected", JSON.stringify(settled));
  assert.deepEqual([...settled.result.effective.prev].sort(), heads);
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
  assert.match(done.stdout, /rejected/);
  const help = spawnSync(process.execPath, [cli, "intake", "--help"], { encoding: "utf8", windowsHide: true });
  assert.match(help.stdout, /--supersedes/);
});

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sha256 } from "../../dist/core/hash.js";
import { decisionRevision, makeRequest } from "../../dist/verify/decisions.js";
import { GitRecords, persistDecisionAnswer, retainDecisionPresentation, retainDecisionRequest } from "../../dist/verify/records.js";
import { loadCoreApi, start } from "../../runner/dist/index.js";
import type { Forge, PullRequestReceipt } from "../../runner/src/forge.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import {
  baselineSource, candidateSource, project, pyproject, pythonCheck, pythonEnvironment, testSource,
} from "../fixtures/python-baseline/environment.ts";

const repository = "fixture/python-journey";
const owners = [{ id: "owner", name: "Sample Owner", forge_accounts: ["owner-login"] }];
const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const digest = (bytes: Buffer | string) => "sha256:" + sha256(bytes);
const noWait = async () => {};

async function answerQuestion(cwd: string, packet: string, work: string, pr: number, base: string, head: string) {
  const definition = digest(await readFile(path.join(packet, "definition.md")));
  const criteria = digest(await readFile(path.join(packet, "criteria.json")));
  const evaluation = "python-journey-evaluation";
  const request = makeRequest({
    repository, work: "pr-" + pr, target: work, subject: { kind: "definition", digest: definition },
    decision_kind: "approve", decision_name: "approve-definition", definition_digest: definition,
    criteria_digest: criteria, question: "Approve this definition?", choices: [{ id: "3", label: "approve" }],
    evaluation_id: evaluation, policy_revision: decisionRevision(base), allowed_actors: ["owner"],
  });
  const records = new GitRecords(cwd);
  assert.equal(await retainDecisionRequest(records, request, noWait), true);
  const presentedAt = new Date();
  assert.equal(await retainDecisionPresentation(records, request, {
    request_id: request.request_id, repository, work: request.work, evaluation_id: evaluation, commit: head,
    presented_at: presentedAt.toISOString(), visible_source_id: "100",
    proof: { owners, level: "verify", pr_author: "contributor", minimum_strength: "forge-verified" },
  }, noWait), true);
  const body = "/tenet approve @" + evaluation;
  const answered = await persistDecisionAnswer({
    pr, store: records, current: { evaluation_id: evaluation, commit: head }, wait: noWait,
    event: { kind: "issue_comment", repository, source_id: "101", actor_login: "owner-login", body,
      created_at: new Date(presentedAt.getTime() + 1000).toISOString(), content_digest: digest(body) },
  });
  assert.equal(answered.result.decision?.actor, "owner", JSON.stringify(answered.result));
}

test("careful Python work stops for the Owner, proves its base failure, then readies its draft", { timeout: 360_000 }, async (t) => {
  const coreApi = createRequire(here("../../runner/dist/core-api.js"));
  assert.equal(await realpath(coreApi.resolve("@vedprakash-m/tenet")), await realpath(here("../../dist/sdk.js")));

  const repo = await tmpRepo("python-journey");
  t.after(repo.cleanup);
  const external = await mkdtemp(path.join(os.tmpdir(), "tenet-python-journey-"));
  t.after(() => rm(external, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const sourceFile = project + "/__init__.py";
  const testFile = "tests/test_answer.py";
  await cp(here("../../kit"), path.join(repo.path, "kit"), { recursive: true });
  await repo.write("tenet.yaml", JSON.stringify({
    standard: "0.4.1", kit_path: "kit", level: "observe", paths: { records: "tenet" },
    owners, checks: { python: { ...pythonCheck, setup: [] } },
  }));
  await repo.write("pyproject.toml", pyproject);
  await repo.write(".gitignore", ".venv/\n.tenet/\n__pycache__/\n");
  await repo.write(sourceFile, baselineSource);
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "Python base"]);
  repo.git(["branch", "-M", "main"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();

  const origin = path.join(external, "origin.git");
  const originUrl = "https://forge.invalid/" + repository + ".git";
  const previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
  process.env.GIT_ALLOW_PROTOCOL = "file";
  t.after(() => {
    if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
    else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
  });
  repo.git(["init", "--bare", origin]);
  repo.git(["--git-dir=" + origin, "symbolic-ref", "HEAD", "refs/heads/main"]);
  repo.git(["config", "url." + origin.replaceAll("\\", "/") + ".insteadOf", originUrl]);
  repo.git(["remote", "add", "origin", originUrl]);
  repo.git(["push", "origin", "main"]);
  repo.git(["remote", "set-head", "origin", "main"]);

  const env = await pythonEnvironment(repo.path, { editable: "flat" });
  const log = path.join(external, "steps.log");
  const settings = path.join(external, "settings.json");
  await writeFile(settings, JSON.stringify({
    log, python: env.executable, project, sourceFile, testFile, candidateSource, testSource,
  }));
  await repo.write(".tenet/runner.yaml", JSON.stringify({
    schema_version: 1, default_adapter: "command",
    adapters: { command: { argv: [process.execPath, here("../fixtures/python-baseline/host.mjs"),
      settings, "{card}", "{skill}", "{assignment}"] } },
  }));

  const cli = here("../../dist/cli.js");
  const commands = path.join(external, "commands");
  await mkdir(commands);
  if (process.platform === "win32") {
    await writeFile(path.join(commands, "tenet.cmd"), '@echo off\r\n"' + process.execPath + '" "' + cli + '" %*\r\n');
  } else {
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    await writeFile(path.join(commands, "tenet"), "#!/bin/sh\nexec " + quote(process.execPath) + " " + quote(cli) + ' "$@"\n', { mode: 0o755 });
  }
  const previousPath = process.env.PATH;
  process.env.PATH = [commands, path.dirname(env.executable), previousPath].filter(Boolean).join(path.delimiter);
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });

  let draft: PullRequestReceipt | undefined;
  const ready: number[] = [];
  const forge: Forge = {
    async findPullRequests({ head, base }) {
      return draft?.head === head && draft.base === base ? [draft] : [];
    },
    async createDraft({ head, base }) {
      assert.equal(draft, undefined);
      draft = { head, base, number: 1 };
      return draft;
    },
    async ready({ number }) { ready.push(number); },
    async headForPullRequest() { assert.ok(draft); return draft.head; },
  };
  const errors: string[] = [];
  const core = await loadCoreApi();
  const settingsForStart = {
    cwd: repo.path, adapter: "command", core, forge, keepTranscripts: true,
    onError: (error: { code: string; message: string }) => errors.push(error.code + ": " + error.message),
  } as const;
  const asked = await start({
    ...settingsForStart, until: "approval",
    newWork: { title: "Correct the Python sample answer", type: "feature", workType: "feature", lane: "careful", base: "main" },
  });
  assert.equal(asked.works[0]?.state, "waiting-human", JSON.stringify({ asked, errors }));
  assert.match(errors.join("\n"), /recorder.*approval request/i);
  assert.ok(draft, "the question is about a draft pull request");
  assert.deepEqual(ready, []);
  const steps = () => readFile(log, "utf8").then((text) => text.trim().split("\n"));
  assert.deepEqual(await steps(), ["define/shape", "define/review"]);

  const work = asked.works[0].work;
  const checkout = path.join(repo.path, ".tenet", "runs", work, "worktree");
  const packets = path.join(checkout, "tenet", "packets");
  const name = (await readdir(packets)).find((entry) => entry.startsWith(work + "-"));
  assert.ok(name);
  const packet = path.join(packets, name);
  const remoteHead = () => repo.git(["--git-dir=" + origin, "rev-parse", "refs/heads/" + draft!.head]).trim();
  await answerQuestion(repo.path, packet, work, draft.number, base, remoteHead());
  repo.git(["fetch", "origin", "refs/tenet/records:refs/tenet/records"]);
  errors.length = 0;

  const finished = await start({ ...settingsForStart, works: [work], until: "pull-request" });
  const launched = await steps();
  const diagnostics = JSON.stringify({ finished, errors, launched });
  assert.ok(launched.includes("define/tests"), diagnostics);
  assert.match(await readFile(path.join(external, "tests.xml"), "utf8"), /<failure\b/);
  const pins = path.join(packet, "pins");
  const entries = await readdir(pins).catch((error) => {
    throw new Error("The runner did not record a test pin: " + diagnostics, { cause: error });
  });
  assert.equal(entries.length, 1);
  const pin = JSON.parse(await readFile(path.join(pins, entries[0]), "utf8"));
  assert.deepEqual(pin.cases, ["AB-1"]);
  if (pin.baseline.result === "inconclusive") {
    assert.deepEqual(ready, []);
    assert.ok(!launched.includes("build/work"), diagnostics);
  }
  assert.equal(pin.baseline.result, "fail", "The real pin must prove failure on the Python base: " + diagnostics);
  assert.equal(pin.baseline.failure_id, "AB-1");
  assert.ok(launched.includes("build/work"), diagnostics);
  assert.doesNotMatch(await readFile(path.join(external, "work.xml"), "utf8"), /<(?:failure|error)\b/);
  assert.deepEqual(ready, [draft.number], diagnostics);
  assert.equal(finished.works[0]?.state, "reached", diagnostics);
  assert.equal(repo.git(["--git-dir=" + origin, "show", remoteHead() + ":" + sourceFile]), candidateSource);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const instrument = fileURLToPath(
  new URL(
    "../../tenet/packets/CP-0016-problem-validation-and-baselines/evidence/vm1-instrument.mjs",
    import.meta.url,
  ),
);

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "tenet-vm1-"));
  const key = "external sealed key\n";
  const keyPath = path.join(directory, "answer-key.sealed.md");
  const expectedPath = path.join(directory, "expected.json");
  const submissionPath = path.join(directory, "submission.json");
  const expected = {
    case: "C1",
    work: "pr-144",
    questions: {
      authorization: { state: "authorized", actor: "ved", tested_revision: "11ebd914" },
      checks: { state: "passed", total: 4, passed: 4, failed: 0 },
      proceed: { may_proceed: true },
      resolver: [],
    },
  };
  const submission = {
    participant: "fresh-1",
    work: "pr-144",
    started_at_utc: "2026-12-15T20:00:00.000Z",
    submitted_at_utc: "2026-12-15T20:02:30.000Z",
    timed_out: false,
    reconstruction: {
      records_revision: "1234567890abcdef1234567890abcdef12345678",
      work: "pr-144",
      authorization: { state: "authorized", actor: "ved", tested_revision: "11ebd914" },
      checks: { state: "passed", total: 4, passed: 4, failed: 0, skipped: 0 },
      disposition: {
        may_proceed: true,
        reason: "Exact-head proof passed and an accepted decision is bound to the same evaluation and revision.",
      },
      unknowns: [],
      sources: ["proof/pr-144/latest", "decisions/accepted/approve-pr-144.json"],
    },
  };
  await writeFile(keyPath, key);
  await writeFile(expectedPath, JSON.stringify(expected));
  await writeFile(submissionPath, JSON.stringify(submission));
  return {
    directory,
    keyPath,
    expectedPath,
    submissionPath,
    digest: createHash("sha256").update(key).digest("hex"),
    submission,
  };
}

function run(paths: Awaited<ReturnType<typeof fixture>>) {
  return spawnSync(
    process.execPath,
    [
      instrument,
      "--key",
      paths.keyPath,
      "--expected",
      paths.expectedPath,
      "--submission",
      paths.submissionPath,
      "--key-sha256",
      paths.digest,
    ],
    { encoding: "utf8", windowsHide: true },
  );
}

test("V-M1 instrument emits timing and four record-only scores without writing", async () => {
  const paths = await fixture();
  const before = (await readdir(paths.directory)).sort();
  const result = run(paths);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual((await readdir(paths.directory)).sort(), before);
  const output = JSON.parse(result.stdout);
  assert.equal(output.elapsed_minutes, 2.5);
  assert.deepEqual(output.questions, {
    authorization: 1,
    checks: 1,
    proceed: 1,
    resolver: 1,
  });
  assert.equal(output.correct_questions, 4);
  assert.equal(output.all_four_right, true);
});

test("V-M1 instrument scores only the required expected facts", async () => {
  const paths = await fixture();
  paths.submission.reconstruction.disposition.may_proceed = false;
  await writeFile(paths.submissionPath, JSON.stringify(paths.submission));
  const result = run(paths);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.questions.proceed, 0);
  assert.equal(output.correct_questions, 3);
  assert.equal(output.all_four_right, false);
});

test("V-M1 instrument rejects non-records sources", async () => {
  const paths = await fixture();
  paths.submission.reconstruction.sources = ["https://github.com/vedprakash-m/tenet/pull/144"];
  await writeFile(paths.submissionPath, JSON.stringify(paths.submission));
  const result = run(paths);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /records-ref-only/);
  assert.equal((await readFile(paths.submissionPath, "utf8")).includes("https://github.com/"), true);
});

test("V-M1 instrument rejects the wrong sealed key", async () => {
  const paths = await fixture();
  paths.digest = "0".repeat(64);
  const result = run(paths);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /sealed key SHA-256 mismatch/);
});

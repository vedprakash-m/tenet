#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const sealedKeySha256 =
  "6F3A23D6E4E6809FD9FDB54F7188411B4DF85246C5A1780DAB1F42630ACA523E";

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function argumentsFrom(argv) {
  const values = {};
  for (let index = 2; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined || !flag?.startsWith("--")) {
      fail("Usage: vm1-instrument.mjs --key <file> --expected <json> --submission <json> [--key-sha256 <hex>]");
    }
    values[flag.slice(2)] = value;
  }
  return values;
}

function object(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(`${label} must be an object`);
  }
  return value;
}

function readJson(filename, label) {
  try {
    return object(JSON.parse(readFileSync(filename, "utf8")), label);
  } catch (error) {
    fail(`${label} could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function matches(expected, actual) {
  if (expected === null || typeof expected !== "object") return expected === actual;
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      expected.length === actual.length &&
      expected.every((value, index) => matches(value, actual[index]))
    );
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
  return Object.entries(expected).every(([key, value]) => matches(value, actual[key]));
}

function timestamp(value, label) {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    fail(`${label} must be an ISO-8601 timestamp`);
  }
  return value;
}

function recordsSource(value) {
  return (
    typeof value === "string" &&
    (value.startsWith("proof/") ||
      value.startsWith("decisions/") ||
      value.startsWith("observations/"))
  );
}

const args = argumentsFrom(process.argv);
if (!args.key || !args.expected || !args.submission) {
  fail("Usage: vm1-instrument.mjs --key <file> --expected <json> --submission <json> [--key-sha256 <hex>]");
}

const expectedDigest = (args["key-sha256"] ?? sealedKeySha256).toUpperCase();
let keyBytes;
try {
  keyBytes = readFileSync(args.key);
} catch (error) {
  fail(`key could not be read: ${error instanceof Error ? error.message : String(error)}`);
}
const actualDigest = createHash("sha256").update(keyBytes).digest("hex").toUpperCase();
if (actualDigest !== expectedDigest) {
  fail(`sealed key SHA-256 mismatch: expected ${expectedDigest}, got ${actualDigest}`);
}

const expected = readJson(args.expected, "expected answers");
const submission = readJson(args.submission, "submission");
if (expected.work !== submission.work) fail("expected and submission work IDs differ");

const reconstruction = object(submission.reconstruction, "submission.reconstruction");
if (reconstruction.work !== submission.work) fail("reconstruction work ID differs from submission");
if (
  typeof reconstruction.records_revision !== "string" ||
  !/^[0-9a-f]{40,64}$/i.test(reconstruction.records_revision)
) {
  fail("reconstruction.records_revision must be a records commit");
}
if (
  !Array.isArray(reconstruction.sources) ||
  reconstruction.sources.length === 0 ||
  !reconstruction.sources.every(recordsSource)
) {
  fail("reconstruction sources must be non-empty and records-ref-only");
}

const expectedQuestions = object(expected.questions, "expected.questions");
const questions = {
  authorization: Number(matches(expectedQuestions.authorization, reconstruction.authorization)),
  checks: Number(matches(expectedQuestions.checks, reconstruction.checks)),
  proceed: Number(matches(expectedQuestions.proceed, reconstruction.disposition)),
  resolver: Number(matches(expectedQuestions.resolver, reconstruction.unknowns)),
};

const startedAt = timestamp(submission.started_at_utc, "submission.started_at_utc");
const submittedAt = timestamp(submission.submitted_at_utc, "submission.submitted_at_utc");
const elapsedMinutes = (Date.parse(submittedAt) - Date.parse(startedAt)) / 60_000;
if (!Number.isFinite(elapsedMinutes) || elapsedMinutes < 0) {
  fail("submission timestamps produce a negative or invalid elapsed time");
}

const correct = Object.values(questions).reduce((sum, value) => sum + value, 0);
process.stdout.write(
  `${JSON.stringify(
    {
      schema_version: 1,
      participant: submission.participant ?? null,
      case: expected.case ?? null,
      work: submission.work,
      records_revision: reconstruction.records_revision,
      started_at_utc: startedAt,
      submitted_at_utc: submittedAt,
      elapsed_minutes: Number(elapsedMinutes.toFixed(2)),
      timed_out: submission.timed_out === true,
      questions,
      correct_questions: correct,
      all_four_right: correct === 4,
      key_sha256: actualDigest,
      sources: reconstruction.sources,
    },
    null,
    2,
  )}\n`,
);

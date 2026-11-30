import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const temp = path.join(root, ".test-tmp");
mkdirSync(temp, { recursive: true });
const scratch = mkdtempSync(path.join(temp, "cp0019-"));
after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const compiled = spawnSync(process.execPath, [
  "node_modules/typescript/bin/tsc", "--target", "ES2023", "--module", "NodeNext",
  "--moduleResolution", "NodeNext", "--strict", "--noUncheckedIndexedAccess",
  "--exactOptionalPropertyTypes", "--verbatimModuleSyntax", "--skipLibCheck",
  "--outDir", scratch, "--rootDir", "src", "src/verify/decisions.ts",
], { cwd: root, encoding: "utf8" });
assert.equal(compiled.status, 0, compiled.error?.message || compiled.stderr || compiled.stdout);
const { makeRequest, renderRequest, answerRecorderKey, keyWasRevoked, parseDecisionReply } =
  await import(pathToFileURL(path.join(scratch, "verify", "decisions.js")).href);

const sample = {
  repository: "example/project",
  work: "pr-7",
  target: "AB-1",
  subject: { kind: "git-tree", digest: `sha256:${"1".repeat(64)}` },
  decision_kind: "approve",
  question: "Approve the change?",
  choices: [{ id: "1", label: "stop" }, { id: "2", label: "approve" }],
  evaluation_id: "d1",
  policy_revision: `sha256:${"a".repeat(64)}`,
  allowed_actors: ["pat", "jo"],
  expires_at: "2026-11-28T00:00:00Z",
};

test("[R-090] the request sorts actor IDs and preserves choice order", () => {
  const request = makeRequest(sample);
  assert.deepEqual(request.allowed_actors, ["jo", "pat"]);
  assert.deepEqual(sample.allowed_actors, ["pat", "jo"]);
  assert.equal(makeRequest({ ...sample, allowed_actors: ["jo", "pat"] }).request_id, request.request_id);
  assert.notEqual(makeRequest({ ...sample, choices: [...sample.choices].reverse() }).request_id, request.request_id);
  assert.notEqual(makeRequest({ ...sample, evaluation_id: "d2" }).request_id, request.request_id);
  assert.equal(renderRequest(request).split("\n").at(-1), "");
});

test("[R-101] parse only explicit reply commands", () => {
  assert.deepEqual(parseDecisionReply("/tenet approve"), { kind: "approve" });
  assert.deepEqual(parseDecisionReply("/tenet pick 2 @eval"), { kind: "pick", choice_id: "2", evaluation_id: "eval" });
  assert.deepEqual(parseDecisionReply("/tenet bless tenet/intent.md#retry @eval"), {
    kind: "bless", doc: "tenet/intent.md", section: "retry", evaluation_id: "eval",
  });
  assert.deepEqual(parseDecisionReply("/tenet not-useful FND-42 false positive"), {
    kind: "not-useful", finding_id: "FND-42", reason: "false positive",
  });
  for (const body of ["> /tenet approve", "/tenet approve @", "/tenet pick 0", "/tenet bless no-section",
    "/tenet not-useful FND-42", "This isn't a reply\n/tenet approve"]) {
    assert.equal(parseDecisionReply(body), null);
  }
});

test("[R-102] the exact redelivery key includes repository and source kind", () => {
  const request = makeRequest(sample);
  const source = { repository: sample.repository, kind: "issue_comment", source_id: "100", content_digest: "a" };
  const key = answerRecorderKey(request, source);
  assert.equal(answerRecorderKey(request, { ...source }), key);
  assert.notEqual(answerRecorderKey(request, { ...source, repository: "other/project" }), key);
  assert.notEqual(answerRecorderKey(request, { ...source, kind: "pull_request_review" }), key);
  assert.notEqual(answerRecorderKey(request, { ...source, content_digest: "b" }), key);
  assert.notEqual(answerRecorderKey({ ...request, evaluation_id: "d2" }, source), key);
});

test("[R-123] revocation applies at the recorded time", () => {
  const revoked = "2026-11-28T00:00:00Z";
  assert.equal(keyWasRevoked("2026-11-27T23:59:59Z", revoked), false);
  assert.equal(keyWasRevoked(revoked, revoked), true);
  assert.equal(keyWasRevoked(revoked, undefined), false);
});

const cases = process.env.TENET_DECISION_CASES_DIR;
if (cases) {
  const read = (id: string, file: string) => JSON.parse(readFileSync(path.join(cases, id, file), "utf8"));

  test("p01 · independent request ID and byte-pinned Markdown", () => {
    const id = "p01-make-and-render-request";
    const request = makeRequest(read(id, "input.json").input);
    assert.deepEqual({
      request_id: request.request_id,
      allowed_actors: request.allowed_actors,
      rendered: renderRequest(request),
    }, read(id, "expected.json"));
  });

  test("n06 and p11 · historical key revocation projections", () => {
    for (const [id, name] of [
      ["n06-revoked-key-and-verify-self-approve", "revoked-key"],
      ["p11-scoped-two-requests-and-earlier-key-signature", "signature-before-key-revoked-remains-valid"],
    ] as const) {
      const input = read(id, "input.json").scenarios.find((scene: { name: string }) => scene.name === name);
      const expected = read(id, "expected.json").scenarios.find((scene: { name: string }) => scene.name === name);
      const owner = input.snapshot.owners.find((item: { id: string }) => item.id === input.actor);
      const key = owner.keys.find((item: { public_key: string }) => item.public_key === input.public_key);
      const revoked = keyWasRevoked(input.signed_at, key.revoked);
      assert.deepEqual(revoked ? ["TN-DEC-KEY-REVOKED"] : [], expected.finding_codes);
      if (Object.hasOwn(expected, "valid")) assert.equal(!revoked, expected.valid);
    }
  });

  test("p12 · source identity across independent repository inputs", () => {
    const { entries: [first, second] } = read("p12-cross-repo-same-source-id-distinct", "input.json");
    assert.equal(first.event.source_id, second.event.source_id);
    assert.notEqual(answerRecorderKey(first.request, first.event),
      answerRecorderKey(first.request, { ...first.event, repository: second.event.repository }));
  });
}

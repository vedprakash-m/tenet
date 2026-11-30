import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { answerRecorderKey, keyWasRevoked, makeRequest, renderRequest } from "../../../dist/verify/decisions.js";
import { presentGateDecision } from "../../../dist/verify/record.js";
import { persistDecisionAnswer, readProofRecord, retainDecisionPresentation, retainDecisionRequest } from "../../../dist/verify/records.js";

const directory = process.env.TENET_DECISION_CASES_DIR ??
  fileURLToPath(new URL("../../../pkg/conformance/decisions/", import.meta.url));
const suiteRoot = fileURLToPath(new URL(".", import.meta.url));
const manifest = JSON.parse(readFileSync(path.join(suiteRoot, "manifest.json"), "utf8"));
const noWait = async () => {};

function memoryStore(fail = false) {
  const files: Record<string, string> = {};
  let writes = 0;
  const read = async () => ({ tip: String(writes), files: { ...files } });
  return {
    files, read, readDecisions: read,
    async write(snapshot, change) {
      if (fail || snapshot.tip !== String(writes)) return false;
      Object.assign(files, change);
      writes += 1;
      return true;
    },
  };
}

// Case expectations pin selected fields of otherwise larger records.
function project(actual: unknown, expected: unknown): unknown {
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual));
    assert.equal(actual.length, expected.length);
    return actual.map((value, index) => project(value, expected[index]));
  }
  if (expected && typeof expected === "object") {
    assert.ok(actual && typeof actual === "object", JSON.stringify(expected));
    return Object.fromEntries(Object.entries(expected).map(([key, value]) => [
      key, key.endsWith("_path_prefix") || key === "observation_path_prefix" ?
        String(actual[key]).slice(0, String(value).length) : project(actual[key], value),
    ]));
  }
  return actual;
}

function pathKeys(store: ReturnType<typeof memoryStore>, prefix: string) {
  return Object.keys(store.files).filter((filename) => filename.startsWith(prefix));
}

function pinnedRequest(scene) {
  if (scene.request || scene.pending_requests) return scene.pending_requests ?? [scene.request];
  return [makeRequest({
    repository: scene.event.repository, work: scene.work, target: "findings",
    subject: { kind: "git-tree", digest: "sha256:" + "1".repeat(64) },
    decision_kind: "approve", question: "Review the findings", choices: [],
    evaluation_id: scene.evaluation_id, policy_revision: "sha256:" + "2".repeat(64),
    allowed_actors: scene.snapshot.owners.map(({ id }) => id), expires_at: "2026-11-24T00:00:00Z",
  })];
}

function fixtureProof(scene) {
  const snapshot = scene.snapshot;
  const shown = snapshot.presented_evaluation;
  const pinned = shown && shown.evaluation_id === scene.request?.evaluation_id && shown.target === scene.request?.target
    ? shown : scene.waiver_context;
  const scope = pinned?.scope;
  const expiry = pinned?.expiry;
  return {
    owners: snapshot.owners,
    level: snapshot.level, pr_author: snapshot.pr_author, minimum_strength: "forge-verified" as const,
    ...(scene.section_context ? { blessing: scene.section_context } : {}),
    ...(scene.findings ? { finding_ids: scene.findings } : {}),
    ...(scope !== undefined && expiry ? { waiver: { scope, expiry } } : {}),
    ...(snapshot.pr_agent_session_owner ? { agent_session_owner: snapshot.pr_agent_session_owner } : {}),
    ...(snapshot.host_credential_separation_attested !== undefined ?
      { credential_separation_attested: snapshot.host_credential_separation_attested } : {}),
    resolve_source_ids: (scene.events ?? []).filter((event) => event.resolves_conflict === true).map(({ source_id }) => source_id),
  };
}

function fixtureEvent(request, event) {
  return {
    ...event,
    repository: event.repository ?? request.repository,
    actor_login: event.author_login ?? event.reviewer_login,
  };
}

async function prove(scene, store = memoryStore(scene.persist_request_ok === false)) {
  if (scene.op === "makeAndRenderRequest") {
    const request = makeRequest(scene.input);
    return { ...request, rendered: renderRequest(request) };
  }
  if (scene.op === "gateHandoff") {
    const request = await presentGateDecision({
      gate: { next: scene.gate_next }, request: scene.pinned_request, proof: scene.pinned_proof,
      commit: "", publish: async () => assert.fail("an incomplete request must never be published"),
      store, wait: noWait,
    });
    return { request_issued: request !== null, requests_written: pathKeys(store, "decisions/requests/").length };
  }
  if (scene.signed_at) {
    const key = scene.snapshot.owners.find(({ id }) => id === scene.actor).keys.find(({ public_key }) => public_key === scene.public_key);
    const revoked = keyWasRevoked(scene.signed_at, key.revoked);
    return { valid: !revoked && Date.parse(key.added) <= Date.parse(scene.signed_at),
      finding_codes: revoked ? ["TN-DEC-KEY-REVOKED"] : [] };
  }
  if (scene.entries) {
    const results = await Promise.all(scene.entries.map(({ request, event }) =>
      prove({ request, event, snapshot: scene.snapshot })));
    return {
      decisions_recorded: results.filter(({ decision }) => decision !== null).length,
      collapsed_as_redelivery: new Set(results.map(({ filename }) => filename)).size !== results.length,
      repositories: scene.entries.map(({ request }) => request.repository),
    };
  }

  const proof = fixtureProof(scene);
  const commit = scene.presentation?.commit ?? scene.snapshot.tested_commit;
  let requests = [];
  if (scene.request_input) {
    const presentation = await presentGateDecision({
      gate: { next: { action: "request-decision" } }, request: scene.request_input, proof, commit,
      publish: async () => ({ visible_source_id: scene.presentation.visible_source_id, presented_at: scene.presentation.presented_at }),
      store, wait: noWait,
    });
    assert.ok(presentation);
    requests = [makeRequest(scene.request_input)];
  } else {
    requests = pinnedRequest(scene);
    for (const request of requests) {
      if (!await retainDecisionRequest(store, request, noWait)) continue;
      assert.equal(await retainDecisionPresentation(store, request, {
        repository: request.repository, work: request.work, request_id: request.request_id,
        evaluation_id: request.evaluation_id, commit, visible_source_id: "fixture-presentation",
        presented_at: "2026-11-23T11:00:00Z", proof,
      }, noWait), true);
    }
  }
  const [first] = requests;
  const events = scene.events ?? [scene.event];
  const results = [];
  const current = {
    evaluation_id: scene.snapshot.evaluation_id ?? first.evaluation_id,
    commit: scene.snapshot.tested_commit,
  };
  for (const event of events) {
    const qualified = typeof event.body === "string" ? /@(\S+)$/.exec(event.body)?.[1] : undefined;
    // Multi-request fixtures pin all listed evaluations as open. An explicit reply
    // selects one of those immutable presentations.
    if (requests.length > 1 && qualified && requests.some(({ evaluation_id }) => evaluation_id === qualified)) {
      current.evaluation_id = qualified;
    }
    results.push(await persistDecisionAnswer({
      event: fixtureEvent(first, event), pr: Number(first.work.slice(3)), store, current, wait: noWait,
    }));
  }
  const last = results.at(-1);
  const { decision, observation, findings, prompt_fresh_decision } = last.result;
  const decisions = Object.keys(store.files).filter((filename) => /^decisions\/[a-f0-9]{64}\.json$/.test(filename));
  const observationPaths = pathKeys(store, "observations/");
  const hasConflict = findings.some(({ code }) => code === "TN-DEC-CONFLICT");
  return {
    decision, observation, filename: last.filename,
    observations: results.map(({ result }) => result.observation), observations_recorded: observationPaths.length,
    finding_codes: findings.map(({ code }) => code),
    record_kind: last.kept ? readProofRecord(last.filename, Buffer.from(store.files[last.filename])).kind : undefined,
    observation_path_prefix: last.filename,
    unresolved: hasConflict, conflict: hasConflict,
    pending_remaining: requests.length - Number(decision !== null),
    prompt_fresh_decision,
    agent_session_flagged: observation.agent_session !== undefined,
    guarantee_level: observation.agent_session,
    idempotent: results.length > 1 && results.every((answer) => answer.filename === last.filename),
    decisions_recorded: decisions.length,
    request_path_prefix: pathKeys(store, "decisions/requests/")[0],
    presentation_path_prefix: pathKeys(store, "decisions/presentations/")[0],
    decision_path_prefix: decisions[0],
    presentation_pinned_fields: pathKeys(store, "decisions/presentations/").length === 1 ? [
      "request_id", "work", "evaluation_id", "commit", "visible_source_id", "presented_at",
    ].filter((field) => Object.hasOwn(JSON.parse(store.files[pathKeys(store, "decisions/presentations/")[0]]), field)) : [],
  };
}

if (existsSync(directory) || process.env.TENET_DECISION_CASES_DIR) {
  const names = readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .map((entry) => entry.name).sort();
  assert.ok(names.length, "independent decision cases are missing");
  const mapped = new Set(Object.values(manifest.suites).flat());
  for (const name of names) {
    test("[CP-0019 independent] " + name, async () => {
      assert.ok(mapped.has(name.split("-")[0]), "map the independent case in manifest.json");
      const base = path.join(directory, name);
      const input = JSON.parse(readFileSync(path.join(base, "input.json"), "utf8"));
      const expected = JSON.parse(readFileSync(path.join(base, "expected.json"), "utf8"));
      if (input.scenarios) {
        assert.equal(input.scenarios.length, expected.scenarios.length);
        for (const [index, scene] of input.scenarios.entries()) {
          const pinned = expected.scenarios[index];
          const actual = { ...await prove(scene), name: scene.name };
          assert.deepEqual(project(actual, pinned), pinned, scene.name);
        }
      } else {
        assert.deepEqual(project(await prove(input), expected), expected);
      }
    });
  }
}

test("[R-090] decision recorder keys distinguish repositories and source kinds", () => {
  const request = makeRequest({
    repository: "org/repo", work: "pr-1", target: "AB-1", subject: { kind: "git-tree", digest: "sha256:" + "1".repeat(64) },
    decision_kind: "approve", question: "Approve?", choices: [], evaluation_id: "a", policy_revision: "sha256:" + "2".repeat(64),
    allowed_actors: ["ved"], expires_at: "2026-11-24T00:00:00Z",
  });
  const event = { repository: request.repository, kind: "issue_comment" as const, source_id: "7", content_digest: "a" };
  assert.notEqual(answerRecorderKey(request, event), answerRecorderKey(request, { ...event, repository: "org/elsewhere" }));
  assert.notEqual(answerRecorderKey(request, event), answerRecorderKey(request, { ...event, kind: "pull_request_review" }));
});

test("[CP-0019] a mismatched workflow or changed reply cannot assert forge authority", async () => {
  const { GitHubForge } = await import("../../../dist/verify/forge.js");
  const repository = "fixture/project";
  const head = "a".repeat(40);
  const time = "2026-11-23T12:00:00Z";
  const source = {
    id: 10, issue_url: "https://api.github.com/repos/fixture/project/issues/1", user: { login: "owner" },
    created_at: time, updated_at: time, body: "/tenet approve @eval",
  };
  const recordedRun = {
    path: ".github/workflows/tenet-decision-capture.yml", conclusion: "success",
    run_attempt: 1, repository: { full_name: repository }, head_sha: head,
    actor: source.user, event: "issue_comment",
  };
  let live = source;
  const api = new GitHubForge(repository, async (_method, resource) => ({
    status: 200, data: resource.endsWith("/actions/runs/5") ? recordedRun : live,
  }));
  const run = { id: "5", attempt: 1, workflow: "Tenet decision capture", head, repository, startedAt: time };
  const payload = { repository: recordedRun.repository, issue: { number: 1, pull_request: {} }, action: "created", comment: source };
  assert.equal((await api.decisionCapture(run, payload))?.event.actor_login, "owner");
  assert.equal(await api.decisionCapture({ ...run, workflow: "another workflow" }, payload), null);
  assert.equal(await api.decisionCapture(run, { ...payload, comment: { ...source, body: "/tenet pick 1 @eval" } }), null);
  assert.equal(await api.decisionCapture(run, { ...payload, issue: { number: 2, pull_request: {} } }), null);
  live = { ...source, updated_at: "2026-11-23T12:02:00Z", body: "/tenet pick 1 @eval" };
  const superseded = await api.decisionCapture(run, payload);
  assert.equal(superseded?.event.edited, true);
});

test("[CP-0019] a waiver needs the evaluation's pinned scope and expiry", async () => {
  const request = makeRequest({
    repository: "fixture/project", work: "pr-1", target: "AB-1",
    subject: { kind: "git-tree", digest: "sha256:" + "b".repeat(64) },
    decision_kind: "waive", question: "Waive this check?", choices: [], evaluation_id: "eval",
    policy_revision: "sha256:" + "c".repeat(64), allowed_actors: ["owner"], expires_at: "2026-11-24T00:00:00Z",
  });
  const scene = {
    request,
    snapshot: { owners: [{ id: "owner", forge_accounts: ["reviewer"] }], level: "protect",
      pr_author: "builder", tested_commit: "b".repeat(40) },
    event: { kind: "issue_comment", source_id: "42", author_login: "reviewer",
      body: "/tenet approve @eval", reason: "An approved exception", created_at: "2026-11-23T12:00:00Z",
      content_digest: "sha256:" + "d".repeat(64) },
  };
  const expiry = "2026-11-24T00:00:00Z";
  assert.equal((await prove({ ...scene, waiver_context: { expiry } })).decision, null);
  const scope = { claim: "AB-1" };
  const recorded = await prove({ ...scene, waiver_context: { scope, expiry } });
  assert.equal(recorded.decision?.kind, "waive");
  assert.deepEqual(recorded.decision?.scope, scope);
  assert.equal(recorded.decision?.expiry, expiry);
});

test("[CP-0019] an unqualified reply can only select a request that permits its actor", async () => {
  const common = {
    repository: "fixture/project", work: "pr-1", target: "AB-1",
    subject: { kind: "git-tree", digest: "sha256:" + "b".repeat(64) },
    decision_kind: "approve" as const, question: "Approve?", choices: [], evaluation_id: "eval",
    policy_revision: "sha256:" + "c".repeat(64), expires_at: "2026-11-24T00:00:00Z",
  };
  const first = makeRequest({ ...common, allowed_actors: ["other"] });
  const second = makeRequest({ ...common, target: "AB-2", allowed_actors: ["owner"] });
  const result = await prove({
    pending_requests: [first, second],
    snapshot: { owners: [{ id: "owner", forge_accounts: ["reviewer"] }], level: "protect",
      pr_author: "builder", tested_commit: "b".repeat(40) },
    event: { kind: "issue_comment", source_id: "42", author_login: "reviewer",
      body: "/tenet approve", created_at: "2026-11-23T12:00:00Z", content_digest: "sha256:" + "d".repeat(64) },
  });
  assert.equal(result.decision?.request_id, second.request_id);
  assert.deepEqual(result.finding_codes, []);
});

test("[CP-0019] a presentation and answer survive a records-ref round trip and exact redelivery", async (t) => {
  const { tmpRepo } = await import("../../helpers/tmpRepo.ts");
  const { GitRecords } = await import("../../../dist/verify/records.js");
  const origin = await tmpRepo("decision-records-origin");
  const runner = await tmpRepo("decision-records-runner");
  t.after(async () => { await runner.cleanup(); await origin.cleanup(); });
  runner.git(["remote", "add", "origin", origin.path]);
  const store = new GitRecords(runner.path);
  const request = {
    repository: "fixture/project", work: "pr-1", target: "AB-1",
    subject: { kind: "git-tree", digest: "sha256:" + "a".repeat(64) },
    decision_kind: "waive" as const, question: "Waive this check?", choices: [], evaluation_id: "eval",
    policy_revision: "sha256:" + "b".repeat(64), expires_at: "2026-11-24T00:00:00Z",
    allowed_actors: ["owner"],
  };
  const commit = "c".repeat(40);
  const proof = {
    owners: [{ id: "owner", forge_accounts: ["reviewer"] }], level: "protect" as const, pr_author: "builder",
    minimum_strength: "forge-verified" as const,
    waiver: { scope: { claim: "AB-1" }, expiry: "2026-11-24T00:00:00Z", reason: "Pinned proposal" },
  };
  const presentation = await presentGateDecision({ gate: { next: { action: "request-decision" } },
    request, proof, commit, store, wait: noWait,
    publish: async () => ({ visible_source_id: "check-123", presented_at: "2026-11-23T11:00:00Z" }) });
  assert.ok(presentation);
  const answer = {
    pr: 1, current: { evaluation_id: "eval", commit }, store, wait: noWait,
    event: { kind: "issue_comment" as const, repository: request.repository, source_id: "7", actor_login: "reviewer",
      body: "/tenet approve @eval", created_at: "2026-11-23T12:00:00Z", content_digest: "sha256:" + "d".repeat(64) },
  };
  const recorded = await persistDecisionAnswer(answer);
  assert.equal(recorded.kept, true);
  assert.equal(recorded.result.decision?.kind, "waive");
  assert.equal(recorded.result.decision?.reason, "Pinned proposal");
  const tip = origin.git(["rev-parse", "refs/tenet/records"]);
  assert.deepEqual(await persistDecisionAnswer({ ...answer, current: { ...answer.current, evaluation_id: "later" } }), recorded);
  assert.equal(origin.git(["rev-parse", "refs/tenet/records"]), tip);
  const wire = origin.git(["show", "refs/tenet/records:" + recorded.filename]);
  assert.equal(readProofRecord(recorded.filename, Buffer.from(wire)).kind, "decision-observation");
});

test("[CP-0019] the merged gate hands off an approval only with a caller-pinned request and proof", async () => {
  const { evaluateGate } = await import("../../../dist/kernel/gate.js");
  const gallery = new URL("../../../pkg/conformance/gate/p05-alg07-row6-and-7-human-gates/input.json", import.meta.url);
  const source = JSON.parse(readFileSync(gallery, "utf8")).scenarios[0];
  const gateInput = {
    ...source,
    policy: { ...source.policy, rules: { "acceptance-passed": "enforce" } },
    claims: [{
      ...source.claims[0], id: "AB-1", type: "approve-definition",
      rule: "acceptance-passed", methods: ["approve-definition"],
    }],
  };
  const gate = evaluateGate(gateInput);
  assert.equal(gate.next.action, "request-decision");
  const casePath = path.join(directory, "p14-records-paths-and-presentation-pins", "input.json");
  const scene = JSON.parse(readFileSync(casePath, "utf8")).scenarios[0];
  const request = { ...scene.request_input, work: gateInput.work.id, subject: gateInput.subject, target: "AB-1" };
  const store = memoryStore();
  let publications = 0;
  const handoff = {
    gate, commit: scene.presentation.commit, store, wait: noWait,
    publish: async () => {
      publications += 1;
      return { visible_source_id: scene.presentation.visible_source_id, presented_at: scene.presentation.presented_at };
    },
  };
  const proof = fixtureProof(scene);
  assert.equal(await presentGateDecision({ ...handoff, request: null, proof }), null);
  assert.equal(await presentGateDecision({ ...handoff, request, proof: null }), null);
  assert.equal(publications, 0);
  assert.deepEqual(store.files, {});

  const presentation = await presentGateDecision({ ...handoff, request, proof });
  assert.equal(presentation?.request_id, makeRequest(request).request_id);
  assert.equal(publications, 1);
  const answer = await persistDecisionAnswer({
    pr: Number(request.work.slice(3)), event: fixtureEvent(request, scene.event),
    current: { evaluation_id: request.evaluation_id, commit: handoff.commit }, store, wait: noWait,
  });
  assert.equal(answer.result.decision?.choice_id, "2");
  assert.equal(answer.result.decision?.request_id, presentation?.request_id);
});

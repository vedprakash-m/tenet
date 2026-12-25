// The project the approvals-by-risk tests share.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import type { TestContext } from "node:test";
import { sha256 } from "../../dist/core/hash.js";
import { renderCheckSummary } from "../../dist/verify/card.js";
import { decodeBundle } from "../../dist/verify/bundle.js";
import { decisionRevision, makeRequest } from "../../dist/verify/decisions.js";
import { record } from "../../dist/verify/record.js";
import { GitRecords, persistDecisionAnswer, retainDecisionPresentation, retainDecisionRequest } from "../../dist/verify/records.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

// [CP-0034] B6: approvals by risk, through the real recorder and real GitRecords.
export const repository = "fixture/project";
const now = "2026-12-24T12:00:00Z";
const fixture = JSON.parse(readFileSync("pkg/conformance/health/p08-native-enforce/input.json", "utf8"));
const h = (value: string) => `sha256:${sha256(Buffer.from(value))}`;
export const definition = "A real definition.\n";
const criteria = JSON.stringify({ schema_version: 1, work: "CP-0001", implements: [],
  acceptance: [{ id: "AB-1", text: "Works", class: "outcome", methods: ["test"], pass_rule: "binary", test_ids: [] }] });

export type Review = { actor: string; state?: string; at?: string; old?: boolean };
export type Setup = { committers?: string[] | null; bobAlso?: string[];
  level?: "observe" | "protect" | "verify"; lane?: string | null; baseLane?: string; definedBy?: string;
  author?: string; reviews?: Review[]; noReviews?: boolean; storedDismissal?: string; raised?: number; unlisted?: boolean;
  forgedBy?: string; secondPacket?: string; packetText?: string;
};

export async function world(t: TestContext, setup: Setup = {}) {
  const repo = await tmpRepo("b6-approvals");
  const origin = await tmpRepo("b6-records-origin");
  t.after(repo.cleanup);
  t.after(origin.cleanup);
  repo.git(["remote", "add", "origin", origin.path]);
  const policy = structuredClone(fixture.policy);
  delete policy.health;
  delete policy.rules["health-ratchet"];
  policy.level = setup.level ?? "verify";
  policy.specs = { id_prefix: "R" };
  policy.paths = { records: "tenet" };
  policy.checks = { unit: { run: "fixture", report: "junit" } };
  delete policy.lane_checks;
  policy.owners = [{ id: "ann", forge_accounts: ["Ann", "ann-alt"] }, { id: "bob", forge_accounts: ["bob", ...(setup.bobAlso ?? [])] }];
  policy.bots = [{ id: "robot", forge_accounts: ["robot"] }];
  delete policy.approvals;
  if (!setup.unlisted) policy.approvals = setup.raised === undefined ? {} : { quick: setup.raised };
  const commit = (message: string) => { repo.git(["add", "."]); repo.git(["commit", "--allow-empty", "-qm", message]); return repo.git(["rev-parse", "HEAD"]).trim(); };
  const folder = "tenet/packets/CP-0001-change";
  const packet = (lane: string | null) => `id: CP-0001\ntitle: A change\nlane: ${lane}\n`;
  await repo.write("tenet.yaml", JSON.stringify(policy));
  await repo.write("src/a.ts", "before\n");
  if (setup.baseLane) await repo.write(`${folder}/packet.yaml`, packet(setup.baseLane));
  const base = commit("base");
  await repo.write("src/a.ts", "after\n");
  await repo.write("test/feature.test.ts", '// [AB-1]\ntest("[AB-1] passes", () => {});\n');
  const lane = setup.lane === undefined ? "deep" : setup.lane;
  if (lane !== null) {
    await repo.write(`${folder}/packet.yaml`, packet(lane));
    await repo.write(`${folder}/definition.md`, definition);
    await repo.write(`${folder}/criteria.json`, criteria);
  }
  if (setup.packetText !== undefined) await repo.write(`${folder}/packet.yaml`, setup.packetText);
  if (setup.secondPacket) {
    const other = "tenet/packets/CP-0002-other";
    await repo.write(`${other}/packet.yaml`, `id: CP-0002\ntitle: Another change\nlane: ${setup.secondPacket}\n`);
    await repo.write(`${other}/definition.md`, definition);
    await repo.write(`${other}/criteria.json`, criteria);
  }
  const head = commit("pull request");
  const records = new GitRecords(repo.path);
  const files: Record<string, string> = {};
  const review = (id: string, state: string, digest: string) => ({ forge_source_id: id, state, created_at: "2026-12-24T10:00:00Z",
    content_digest: h(digest), forge_actor: "x" });
  if (setup.forgedBy) {
    files[`observations/pr-8/${"1".repeat(64)}.json`] = JSON.stringify({ kind: "decision-observation", schema_version: 1,
      data: { repository, pr: 8, source_kind: "issue_comment", decision: null, candidate: { kind: "approve",
        name: "approve-definition", target: "CP-0001", actor: setup.forgedBy,
        subject: { kind: "definition", digest: h(definition), base: decisionRevision(base) },
        proof: { strength: "forge-verified", via: "reply", policy_revision: decisionRevision(base) },
        "x-criteria-digest": h(criteria) } } });
  }
  if (setup.storedDismissal) {
    files[`observations/pr-8/${"2".repeat(64)}.json`] = JSON.stringify({ kind: "decision-observation", schema_version: 1,
      data: { repository, pr: 8, source_kind: "pull_request_review", decision: null,
        observation: { ...review(setup.storedDismissal, "dismissed", "dismissed"), revoked: true } } });
  }
  if (Object.keys(files).length) assert.equal(await records.write({ tip: null, files: {} }, files, "records"), true);
  if (setup.definedBy) {
    const request = makeRequest({ repository, work: "pr-8", target: "CP-0001", subject: { kind: "change", digest: h(definition) },
      decision_kind: "approve", decision_name: "approve-definition", definition_digest: h(definition),
      criteria_digest: h(criteria), question: "Approve?", choices: [{ id: "3", label: "Approve" }], evaluation_id: "asked",
      policy_revision: decisionRevision(base), allowed_actors: [setup.definedBy] });
    const login = policy.owners.find((owner: { id: string }) => owner.id === setup.definedBy).forge_accounts[0];
    assert.equal(await retainDecisionRequest(records, request, async () => {}), true);
    assert.equal(await retainDecisionPresentation(records, request, { request_id: request.request_id, repository, work: "pr-8",
      evaluation_id: "asked", commit: head, presented_at: "2026-12-24T09:10:00Z", visible_source_id: "shown",
      proof: { owners: policy.owners, level: "verify", pr_author: setup.author ?? "someone", minimum_strength: "forge-verified" },
    }, async () => {}), true);
    const body = "/tenet approve @asked";
    const answered = await persistDecisionAnswer({ pr: 8, store: records, current: { evaluation_id: "asked", commit: head },
      event: { kind: "issue_comment", repository, source_id: "50", actor_login: login, body, created_at: "2026-12-24T09:20:00Z",
        content_digest: h(body) }, wait: async () => {} });
    assert.equal(answered.result.decision?.actor, setup.definedBy);
  }
  const kept: Record<string, string> = {};
  const evidence = { read: async () => ({ tip: null, files: { ...kept } }),
    write: async (_snapshot: unknown, values: Record<string, string>) => { Object.assign(kept, values); return true; } };
  const xml = Buffer.from('<testsuite><testcase name="[AB-1] passes"/></testsuite>');
  const bundle = decodeBundle(new Map([
    ["bundle.json", Buffer.from(JSON.stringify({ schema_version: 1, "x-repository": repository,
      run: { id: "77", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
      tested: { commit: head, head, base, kind: "head" },
      checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "unit.xml", inputs: [], report_sha256: sha256(xml) }] }))],
    ["unit.xml", xml],
  ]));
  const run = { repository, id: "77", attempt: 1, head, workflow: "Tenet tests", event: "pull_request",
    branch: "feature", default_branch: "main", conclusion: "success", startedAt: now };
  const pull = { number: 8, head, base, body: "## Acceptance\n- [AB-1] passes\n", author: setup.author ?? "someone",
    createdAt: "2026-12-24T09:00:00Z" };
  let asked = 0;
  const published: string[] = [];
  const conclusions: string[] = [];
  // What a test may do to the forge while the recorder is reading it.
  const during: { reviews?: (read: number) => void } = {};
  let read = 0;
  const reviews = (setup.reviews ?? []).map((item, index) => ({ id: String(100 + index), state: item.state ?? "APPROVED",
    commit: item.old ? base : head, submittedAt: item.at ?? `2026-12-24T10:0${index}:00Z`, actor: item.actor,
    contentDigest: h(`review-${index}`) }));
  const signingKey = { private_key: generateKeyPairSync("ed25519").privateKey, key_id: "fixture" };
  const deliver = (event: Parameters<typeof record>[0] = { kind: "workflow_run", repository, run, base, pulls: [8] }) => record(event, {
    check: async () => ({ findings: [] }), touched: async () => [], deltas: async () => [],
    policy: async (ref) => JSON.parse(repo.git(["show", `${ref}:tenet.yaml`])),
    verifyLock: async () => {}, specification: async () => ({ blessed: false, requirements: [], blessings_changed: [] }),
  }, { cwd: repo.path, now: () => new Date(now), version: "0.4.5", render: renderCheckSummary, records, evidence,
    signingKey,
    checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
    forge: { getPullRequest: async () => ({ ...pull }), findPullRequests: async () => [{ ...pull }], latestRun: async () => run,
      downloadBundles: async () => ({ total: 1, missing: 0, bundles: [bundle] }),
      ...(setup.committers === undefined ? {} : { pullRequestCommitters: async () => {
        if (setup.committers === null) throw new Error("a commit has no linked account");
        return setup.committers!;
      } }),
      ...(setup.noReviews ? {} : { pullRequestReviews: async () => { asked++; const now = structuredClone(reviews); during.reviews?.(++read); return now; } }),
      upsertCheckRun: async ({ summary, conclusion }) => { published.push(summary); conclusions.push(conclusion); } },
  });
  const result = await deliver();
  const why = result.card.why.map(({ text }) => text).join("\n");
  const stored = await records.read(["proof/", "rules/", "works/"]);
  return { result, why, published: published.join("\n"), asked: () => asked, stored: Object.values(stored.files).join("\n"),
    deliver, reviews, records, head, repo, pull, run, conclusions, during,
    reads: () => { read = 0; },
    recheck: (delivery: string) => deliver({ kind: "edited", repository, number: 8, recheck: delivery }) };
}

export const owed = /approvals: /;

export const approval = (head: string, actor = "Bob", id = "200") => ({ id, state: "APPROVED", commit: head,
  submittedAt: "2026-12-24T11:00:00Z", actor, contentDigest: "sha256:" + "2".repeat(64) });

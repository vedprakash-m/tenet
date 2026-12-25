// Turning on `level: assure`, through the real recorder, real Git records and real signed evidence (CP-0047).
// Every key here is made inside the test. No hardware is used.
// The project the `assure` tests share.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import type { TestContext } from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { packageVersion } from "../helpers/packageVersion.ts";
import { buildVerify, emptyDeps } from "./build.ts";
import { securityKey, sshsig, type TestKey } from "./assure/sshsig.ts";

buildVerify();
export const { record } = await import("../../dist/verify/record.js");
const { decodeBundle } = await import("../../dist/verify/bundle.js");
export const { sha256, jcs } = await import("../../dist/core/hash.js");
const { signReceipt } = await import("../../dist/core/sign.js");
const { GitEvidence, keepEvidence } = await import("../../dist/verify/evidence.js");
export const { GitRecords, persistDecisionAnswer } = await import("../../dist/verify/records.js");
const { personPresentPayload } = await import("../../dist/verify/attest.js");
export const { makeRequest, recordAnswer } = await import("../../dist/verify/decisions.js");
const { keyChallengePaths } = await import("../../dist/verify/person-present.js");
export const { holdoutReceipt, ratification } = await import("../../dist/verify/assure-readiness.js");
const { policyDigestAt } = await import("../../dist/verify/policy-digest.js");
export const { loadPolicy } = await import("../../dist/policy/index.js");

export const repository = "fixture/project";
export const day = (n: number, hour = 10) => `2029-01-${String(n).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`;
const signingPair = generateKeyPairSync("ed25519");
const signingKey = { algorithm: "ed25519" as const,
  private_key: signingPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString() };

export function tenetYaml(level: string, key: TestKey, options: { holdout?: string; check?: boolean; accounts?: string[] } = {}) {
  return [
    "standard: ~0.1", `level: ${level}`,
    "holdout:", `  mode: ${options.holdout ?? "external"}`, ...options.check === false ? [] : ["  check: hidden-cases", "  app: 4242"],
    "owners:", "  - id: owner", "    name: Owner",
    `    forge_accounts: [${(options.accounts ?? ["owner-login"]).join(", ")}]`,
    "    keys:", `      - public_key: "${key.line}"`, "        added: \"2028-01-01\"",
    "checks:", "  unit:", "    run: tests", "    report: junit", "",
  ].join("\n");
}

export async function world(t: TestContext, baseLevel: "protect" | "verify" | "assure", options: { accounts?: string[] } = {}) {
  const origin = await tmpRepo("assure-origin");
  const repo = await tmpRepo("assure-work");
  t.after(async () => { await repo.cleanup(); await origin.cleanup(); });
  origin.git(["init", "--bare", "--quiet", "remote.git"]);
  repo.git(["remote", "add", "origin", `${origin.path}/remote.git`]);
  const key = securityKey();
  await repo.write("tenet.yaml", tenetYaml(baseLevel, key, options));
  await repo.write("tenet/vision.md", "# Vision\nFirst words.\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  const records = new GitRecords(repo.path);
  const evidence = new GitEvidence(repo.path);
  let commits = 0;
  const commit = async (files: Record<string, string> = {}) => {
    commits += 1;
    await repo.write("src/note.txt", `change ${commits}\n`);
    await repo.write("test/works.test.ts", `// ${commits}\ntest("[AB-1] works", () => {});\n`);
    for (const [name, text] of Object.entries(files)) await repo.write(name, text);
    repo.git(["add", "."]); repo.git(["commit", "-qm", `change ${commits}`]);
    return repo.git(["rev-parse", "HEAD"]).trim();
  };
  const runs = new Map<string, number>();
  const run = async (head: string, at: string, author = "agent-bot", number = 1, onto = base) => {
    if (!runs.has(head)) runs.set(head, runs.size + 1);
    const workflow = { id: String(runs.get(head)), attempt: 1, workflow: "Tenet tests", head, repository, startedAt: at };
    const pull = { number, head, base: onto, body: "## Acceptance\nImplements: R-1\n- [AB-1] works\n", author, state: "open" };
    const report = Buffer.from('<testsuite><testcase name="[AB-1] works"/></testsuite>');
    const files = new Map([["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1, "x-repository": repository,
      run: { id: workflow.id, attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
      tested: { commit: head, head, base: onto, kind: "head" },
      checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 2, report: "report.xml",
        report_sha256: sha256(report), inputs: [] }],
    }))], ["report.xml", report]]);
    const result = await record({ kind: "workflow_run", repository, run: workflow, base: onto },
      { ...emptyDeps, verifyLock: async () => {} } as never, {
        cwd: repo.path, now: () => new Date(at), version: packageVersion, render: () => "card",
        checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
        waitForRetry: async () => {}, records, evidence, signingKey,
        forge: {
          findPullRequests: async () => [pull], getPullRequest: async () => pull, latestRun: async () => workflow,
          downloadBundles: async () => ({ total: 1, missing: 0, bundles: [decodeBundle(files)] }),
          upsertCheckRun: async () => {},
          postDecisionRequest: async () => ({ visible_source_id: `${workflow.id}-${at}`, presented_at: at }),
        } as never,
      });
    const rule = result.card.rules.find((item) => item.rule === "person-present-policy");
    return { ...result, reason: rule?.reason ?? "" };
  };
  const requests = async () => Object.entries((await records.readDecisions(1)).files)
    .filter(([name]) => name.startsWith("decisions/requests/")).map(([, bytes]) => JSON.parse(bytes));
  let replies = 0;
  /** One signed reply to a request, ready to be delivered with the forge's creation time `at`. */
  const answer = async (request: { request_id: string; evaluation_id: string; expires_at: string },
    facts: { committers?: string[]; login?: string } = { committers: [] }) => {
    replies += 1;
    const source = String(replies);
    const pr = Number((request as unknown as { work: string }).work.slice(3));
    const files = (await records.readDecisions(pr)).files;
    const commit = JSON.parse(Object.entries(files).find(([file, bytes]) =>
      file.startsWith("decisions/presentations/") && bytes.includes(request.request_id))![1]).commit as string;
    const challenge = JSON.parse(files[keyChallengePaths(request as never, "owner").issued]!).challenge;
    const signature = sshsig(key, personPresentPayload(request as never, "2", "owner", challenge));
    const deliver = async (at: string) => (await persistDecisionAnswer({ pr, store: records,
      wait: async () => {}, current: { evaluation_id: request.evaluation_id, commit },
      ...(facts.committers ? { committers: facts.committers } : {}), bots: [],
      event: { kind: "issue_comment", repository, source_id: source, actor_login: facts.login ?? "owner-login",
        created_at: at, body: `/tenet sign @${request.evaluation_id}\n${signature}`,
        content_digest: `sha256:${sha256(jcs({ source, signature }))}` } })).result;
    return { deliver };
  };
  const named = async (name: string) => (await requests()).filter((item) => item.decision_name === name)
    .sort((a, b) => a.expires_at.localeCompare(b.expires_at));
  const answers = async (name: string) => {
    const found = [];
    for (const request of await named(name)) found.push(await answer(request));
    return found;
  };
  /** The Owner answers the newest request of `name` with a signature, as `/tenet sign` would post it. */
  const sign = async (name: string, at: string, facts?: { committers?: string[]; login?: string }) =>
    (await answer((await named(name)).at(-1)!, facts)).deliver(at);
  const observe = async (head: string, outcome: Partial<{ complete: boolean; passed: boolean; isolation: string; check_run_id: number; app_id: number }> = {},
    change: Partial<{ tested_commit: string }> = {}, key = signingKey) => {
    const binding = { repository, tested_commit: head, policy_digest: (await policyDigestAt(repo.path, base))!,
      check: "hidden-cases", ...change };
    const receipt = holdoutReceipt(binding, { complete: true, passed: true, isolation: "declared", check_run_id: 991, app_id: 4242, ...outcome });
    assert.equal(await keepEvidence(evidence, signReceipt(receipt, key), async () => {}), true);
  };
  /** Two signed vision approvals on two dates, each on its own change. */
  const ratify = async (files: Record<string, string> = {}) => {
    for (const n of [1, 2]) {
      const head = await commit(files);
      await run(head, day(n));
      assert.equal((await sign("amend-vision", day(n, 11))).decision?.kind, "approve");
    }
  };
  return { repo, base, key, commit, run, requests, answers, sign, observe, ratify };
}

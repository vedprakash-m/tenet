// `assure`: nobody approves their own change. Split from assure-activation.test.ts for time only.
import assert from "node:assert/strict";
import test from "node:test";
import { day, makeRequest, recordAnswer, repository, sha256, world } from "./assure-world.ts";

test("forge-and-signed-separation: an owner who wrote the change, or unknown authorship, does not count", async (t) => {
  for (const [name, accounts, facts, author] of [
    ["the owner committed", ["owner-login"], { committers: ["OWNER-LOGIN"] }, "agent-bot"],
    ["the owner's other account committed", ["owner-login", "owner-work"], { committers: ["owner-work"] }, "agent-bot"],
    ["the committers are unknown", ["owner-login"], {}, "agent-bot"],
    ["a solo owner opened the change", ["owner-login"], { committers: [] }, "owner-login"],
  ] as const) {
    const w = await world(t, "assure", { accounts: [...accounts] });
    for (const n of [1, 2]) {
      const head = await w.commit();
      await w.run(head, day(n), author);
      await w.sign("amend-vision", day(n, 11), { ...facts } as never);
    }
    const head = await w.commit();
    await w.observe(head);
    assert.match((await w.run(head, day(3), author)).reason, /two signed amend-vision approvals/u, name);
  }
});

test("forge-and-signed-separation: at assure a plain reply is checked against every account of the owner", () => {
  const request = makeRequest({ repository, work: "pr-1", target: "tenet.yaml",
    subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` }, decision_kind: "approve", question: "Approve?", choices: [],
    evaluation_id: "e1", policy_revision: `sha1:${"b".repeat(40)}`, allowed_actors: ["owner"] });
  const answer = (level: "verify" | "assure", facts: { pr_author: string; committers?: string[] }) => recordAnswer(request,
    { kind: "issue_comment", repository, source_id: "1", actor_login: "owner-login", created_at: day(1),
      body: "/tenet approve @e1", content_digest: `sha256:${"c".repeat(64)}` },
    { current_evaluation_id: "e1", current_tested_commit: "c", eligible_count: 1, presentation: { request_id: request.request_id,
      repository, work: "pr-1", evaluation_id: "e1", commit: "c", presented_at: day(1, 9), visible_source_id: "1",
      proof: { owners: [{ id: "owner", forge_accounts: ["owner-login", "owner-work"] }], level,
        minimum_strength: "forge-verified", ...facts } } });
  for (const facts of [{ pr_author: "owner-work" }, { pr_author: "agent-bot", committers: ["Owner-Work"] }]) {
    assert.equal(answer("assure", facts).findings[0]?.code, "TN-DEC-SELF-VERIFY");
    assert.equal(answer("verify", facts).decision?.kind, "approve", "below assure nothing changes");
  }
});

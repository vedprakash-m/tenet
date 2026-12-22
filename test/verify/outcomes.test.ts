import assert from "node:assert/strict";
import { test } from "node:test";
import { GitHubForge } from "../../dist/verify/forge.js";

const createdAt = "2026-12-22T01:00:00Z";
const mergedAt = "2026-12-22T02:00:00Z";
const editedAt = "2026-12-22T03:00:00Z";
const head = "a".repeat(40);
const base = "b".repeat(40);
const restPull = {
  number: 1, title: "Merged change", body: "REST description", created_at: createdAt,
  updated_at: editedAt, merged_at: mergedAt, merge_commit_sha: head, node_id: "PR_fixture",
  head: { sha: head }, base: { sha: base },
};

test("[AB-1] merged pull metadata binds description text to its edit time", async () => {
  for (const [lastEditedAt, totalCount, expected] of [
    [editedAt, 1, editedAt],
    [null, 0, null],
    [null, 1, undefined],
    [undefined, 0, undefined],
  ] as const) {
    const forge = new GitHubForge("fixture/project", async (method, resource, body) => {
      if (resource !== "/graphql") return { status: 200, data: [restPull] };
      assert.equal(method, "POST");
      assert.deepEqual(Reflect.get(body as object, "variables"), { id: restPull.node_id });
      return { status: 200, data: { data: { node: {
        id: restPull.node_id, body: "GraphQL description", lastEditedAt, userContentEdits: { totalCount },
      } } } };
    });
    const [pull] = await forge.findPullRequests(head);
    assert.equal(pull?.title, restPull.title);
    assert.equal(pull?.createdAt, createdAt);
    assert.equal(pull?.body, expected === undefined ? restPull.body : "GraphQL description");
    assert.equal(pull?.bodyEditedAt, expected);
  }
});

test("[AB-1] forge errors leave the description edit time unknown", async () => {
  const forge = new GitHubForge("fixture/project", async (_method, resource) => {
    if (resource === "/graphql") throw new Error("forge unavailable");
    return { status: 200, data: [restPull] };
  });
  const [pull] = await forge.findPullRequests(head);
  assert.equal(pull?.updatedAt, editedAt);
  assert.equal(pull?.bodyEditedAt, undefined);
});

import { readFile } from "node:fs/promises";
import path from "node:path";
import { sha256 } from "../../dist/core/hash.js";
import { makeRequest } from "../../dist/verify/decisions.js";
import type { TemporaryRepository } from "./tmpRepo.ts";

export async function sharedApproval(repo: TemporaryRepository, directory = "tenet/packets/CP-0001-test") {
  const definition = await readFile(path.join(repo.path, directory, "definition.md"));
  const criteria = await readFile(path.join(repo.path, directory, "criteria.json"));
  const request = makeRequest({ repository: "test/project", work: "pr-1", target: "CP-0001",
    subject: { kind: "definition", digest: `sha256:${sha256(definition)}` }, decision_kind: "approve",
    decision_name: "approve-definition", definition_digest: `sha256:${sha256(definition)}`,
    criteria_digest: `sha256:${sha256(criteria)}`, question: "Approve", choices: [{ id: "1", label: "approve" }],
    evaluation_id: "evaluation", policy_revision: `sha256:${"a".repeat(64)}`, allowed_actors: ["Owner"] });
  const key = "d".repeat(64);
  const presentation = { request_id: request.request_id, repository: "test/project", work: "pr-1",
    evaluation_id: "evaluation", commit: "f".repeat(40), presented_at: "2026-12-23T10:00:00Z" };
  const decision = { kind: "approve", request_id: request.request_id, evaluation_id: "evaluation",
    name: "approve-definition", target: "CP-0001", subject: request.subject, "x-criteria-digest": request.criteria_digest,
    actor: "Owner", proof: { strength: "forge-verified" } };
  const blob = (value: unknown) => repo.git(["hash-object", "-w", "--stdin"], JSON.stringify(value)).trim();
  const tree = (entries: Array<[string, string, string, string]>) =>
    repo.git(["mktree"], entries.map(([mode, kind, object, name]) => `${mode} ${kind} ${object}\t${name}`).join("\n") + "\n").trim();
  const requests = tree([["100644", "blob", blob(request), "request.json"]]);
  const presentations = tree([["100644", "blob", blob(presentation), "presentation.json"]]);
  const decisions = tree([["040000", "tree", requests, "requests"], ["040000", "tree", presentations, "presentations"],
    ["100644", "blob", blob(decision), `${key}.json`]]);
  const root = tree([["040000", "tree", decisions, "decisions"]]);
  const commit = repo.git(["commit-tree", root, "-m", "shared decision"]).trim();
  repo.git(["config", "remote.origin.url", "https://github.com/test/project.git"]);
  repo.git(["update-ref", "refs/tenet/records", commit]);
  return { request_id: request.request_id, decision_key: key };
}

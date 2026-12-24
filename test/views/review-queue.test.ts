import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const cli = path.resolve("dist/cli.js");

function packet(id: string, status: string, at: string): string {
  return `id: ${id}
title: Work ${id}
type: feature
lane: careful
stage: define
status: ${status}
history:
  - {at: "2026-01-01T00:00Z", to: intake, by: ana}
  - {at: "${at}", from: define, to: ${status === "active" ? "define" : status}, by: ana}
`;
}

test("waiting work is listed oldest first with its age and per-area limit", async () => {
  const repository = await tmpRepo("queue");
  try {
    await repository.write("tenet.yaml", 'standard: "0.1.0"\nareas:\n  core: {paths: ["src/**"], owners: [ana], wip: 1}\n');
    await repository.write("tenet/packets/CP-0001-a/packet.yaml", packet("CP-0001", "waiting-owner", "2026-03-01T00:00Z"));
    await repository.write("tenet/packets/CP-0002-b/packet.yaml", packet("CP-0002", "waiting-owner", "2026-02-01T00:00Z"));
    await repository.write("tenet/packets/CP-0003-c/packet.yaml", packet("CP-0003", "active", "2026-02-01T00:00Z"));
    repository.git(["add", "-A"]);
    repository.git(["commit", "-qm", "base"]);
    for (const id of ["CP-0001", "CP-0002"]) {
      repository.git(["checkout", "-qb", `tenet/${id}-x`]);
      await repository.write(`src/${id}.ts`, "1\n");
      repository.git(["add", "-A"]);
      repository.git(["commit", "-qm", id]);
      repository.git(["checkout", "-q", "-"]);
    }
    const run = spawnSync(process.execPath, [cli, "status", "--reviews", "--json"], { cwd: repository.path, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr + run.stdout);
    const output = JSON.parse(run.stdout);
    const queue = output.result ?? output;
    assert.deepEqual(queue.items.map((item: { id: string }) => item.id), ["CP-0002", "CP-0001"]);
    assert.ok(queue.items[0].age_days > queue.items[1].age_days);
    assert.deepEqual(queue.items[0].areas, ["core"]);
    assert.deepEqual(queue.areas, [{ name: "core", waiting: 2, limit: 1, over: true }]);
  } finally {
    await repository.cleanup();
  }
});

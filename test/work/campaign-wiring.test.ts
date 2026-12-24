import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse, stringify } from "yaml";
import { workNew } from "../../dist/work/operations.js";
import { boardCommand } from "../../dist/commands/board.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const base = "claude/046-third";
const parent = "CP-1000";
const failedChild = "CP-1001";
const now = () => new Date("2026-12-23T00:00:00Z");

type Packet = {
  id: string;
  title: string;
  type: string;
  lane: string;
  stage: string;
  status: string;
  history: { at: string; to: string; by: string }[];
  "x-parent-campaign"?: string;
  "campaign_target"?: string;
  blocked_by?: string[];
};

function packet(id: string, title: string, fields: Partial<Packet> = {}): Packet {
  return {
    id,
    title,
    type: "feature",
    lane: "careful",
    stage: "intake",
    status: "active",
    history: [{ at: "2026-12-23T00:00Z", to: "intake", by: "Owner" }],
    ...fields,
  };
}

async function fixture(campaign: boolean, child?: Packet) {
  const repo = await tmpRepo("campaign-wiring");
  await repo.write("tenet.yaml", [
    "standard: 0.1.0-alpha.0",
    "level: observe",
    "paths: {records: tenet}",
    "checks: {}",
    "",
  ].join("\n"));
  const parentPath = `tenet/packets/${parent}-parent`;
  await repo.write(`${parentPath}/packet.yaml`, stringify(packet(parent, campaign ? "Campaign parent" : "Ordinary parent")));
  if (campaign) {
    await repo.write(`${parentPath}/campaign.yaml`, [
      "targets: [svc-a]",
      "excluded: []",
      "scope: [services/**]",
      "stop: {failed: 1}",
      "",
    ].join("\n"));
  }
  if (child) {
    await repo.write(`tenet/packets/${child.id}-child/packet.yaml`, stringify(child));
  }
  repo.git(["add", "."]);
  repo.git(["commit", "--quiet", "-m", "fixture"]);
  repo.git(["branch", "-M", base]);
  return repo;
}

function branches(repo: Awaited<ReturnType<typeof tmpRepo>>): string[] {
  return repo.git(["for-each-ref", "--format=%(refname)", "refs/heads/"]).trim().split(/\r?\n/).filter(Boolean);
}

function newChild(repo: Awaited<ReturnType<typeof tmpRepo>>, title: string) {
  return workNew({
    title,
    type: "feature",
    workType: "feature",
    lane: "careful",
    base,
    parent,
  }, { cwd: repo.path, now, actor: "Owner" });
}

async function createdPacket(repo: Awaited<ReturnType<typeof tmpRepo>>, branch: string): Promise<Packet> {
  return parse(await readFile(path.join(repo.path, "tenet", "packets", branch.slice("tenet/".length), "packet.yaml"), "utf8")) as Packet;
}

test("a halted campaign refuses a new child without creating a branch", async (t) => {
  const repo = await fixture(true, packet(failedChild, "Failed campaign child", {
    "x-parent-campaign": parent,
    "campaign_target": "svc-a",
    status: "cancelled",
  }));
  t.after(repo.cleanup);
  const before = branches(repo);
  assert.deepEqual(before, [`refs/heads/${base}`]);

  await assert.rejects(newChild(repo, "Halted child"), (error: unknown) => {
    assert.equal((error as { code?: string }).code, "TN-WORK-AUTHORITY");
    return true;
  });

  assert.deepEqual(branches(repo), before);
  assert.equal(repo.git(["branch", "--show-current"]).trim(), base);
});

test("an active campaign allows a child and assigns its sole target without blocking on the parent", async (t) => {
  const repo = await fixture(true, packet(failedChild, "Active campaign child", {
    "x-parent-campaign": parent,
    "campaign_target": "svc-a",
  }));
  t.after(repo.cleanup);

  const { result } = await newChild(repo, "Active child");
  const child = await createdPacket(repo, result.branch);
  assert.equal(repo.git(["branch", "--show-current"]).trim(), result.branch);
  assert.equal(child["x-parent-campaign"], parent);
  assert.equal(child["campaign_target"], "svc-a");
  assert.equal(child.blocked_by, undefined);
});

test("an ordinary parent still blocks its child", async (t) => {
  const repo = await fixture(false);
  t.after(repo.cleanup);

  const { result } = await newChild(repo, "Ordinary child");
  const child = await createdPacket(repo, result.branch);
  assert.equal(repo.git(["branch", "--show-current"]).trim(), result.branch);
  assert.deepEqual(child.blocked_by, [parent]);
  assert.equal(child["x-parent-campaign"], undefined);
  assert.equal(child["campaign_target"], undefined);
});

test("the board reads local campaign files and shows halted counts", async (t) => {
  const repo = await fixture(true, packet(failedChild, "Failed campaign child", {
    "x-parent-campaign": parent, "campaign_target": "svc-a", status: "cancelled",
  }));
  t.after(repo.cleanup);
  const result = await boardCommand.run({ args: [], options: {}, cwd: repo.path, json: true, quiet: false, verbose: false,
    now: () => new Date("2026-12-23T00:00:00Z"), stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });
  assert.ok(result?.result);
  const campaigns = (result.result as { campaigns?: Array<{ id: string; halted: boolean; counts: { unresolved: number } }> }).campaigns;
  assert.deepEqual(campaigns?.[0], { id: parent, title: "Campaign parent", read_only: true, counts: {
    total: 1, automated: 0, by_hand: 0, unresolved: 1, excluded: 0,
  }, halted: true, cost_per_outcome: { value: null, unit: null, source: null, status: "unavailable" } });
});

test("an excluded campaign target takes no new child", async (t) => {
  const repo = await fixture(true);
  t.after(repo.cleanup);
  await repo.write(`tenet/packets/${parent}-parent/campaign.yaml`, ["targets: [svc-a]",
    "excluded: [{target: svc-a, reason: deferred}]", "scope: [services/**]", ""].join("\n"));
  repo.git(["commit", "-qam", "exclude"]);
  const before = branches(repo);

  await assert.rejects(newChild(repo, "Excluded child"), (error: unknown) => {
    assert.equal((error as { code?: string }).code, "TN-WORK-AUTHORITY");
    assert.match((error as Error).message, /excluded/);
    return true;
  });
  assert.deepEqual(branches(repo), before);
});

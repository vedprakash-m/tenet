import assert from "node:assert/strict";
import test from "node:test";
import { campaignAt, campaignHaltedAt } from "../../dist/verify/campaign-record.js";
import { campaignChild } from "../../dist/work/campaign.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

/** Ten children, one for each of ten targets, stopping at three cancelled or blocked. */
test("[CP-0033] the recorder and the local check halt ten children at the same count", async (t) => {
  const repo = await tmpRepo("campaign-halt-ten");
  t.after(() => repo.cleanup());
  const targets = Array.from({ length: 10 }, (_, index) => `svc-${index}`);
  await repo.write("tenet/packets/CP-1000-parent/packet.yaml", "id: CP-1000\ntitle: Parent\n");
  await repo.write("tenet/packets/CP-1000-parent/campaign.yaml",
    `targets: [${targets.join(", ")}]\nexcluded: []\nscope: [services/**]\nstop: {failed: 3}\n`);
  const child = (index: number, state: string) => repo.write(`tenet/packets/CP-20${index}0-child/packet.yaml`,
    `id: CP-20${index}0\nx-parent-campaign: CP-1000\ncampaign_target: svc-${index}\n${state}\n`);
  for (const index of targets.keys()) await child(index, "status: active");
  const both = async () => {
    repo.git(["add", "."]);
    repo.git(["commit", "-qm", "children", "--allow-empty"]);
    const campaign = await campaignAt(repo.path, "HEAD", "tenet", "CP-1000");
    assert.ok(campaign);
    const recorder = await campaignHaltedAt(repo.path, "HEAD", "tenet", campaign);
    const local = await campaignChild(repo.path, "tenet", "CP-1000", "svc-9").then(() => false,
      (error: Error) => { assert.match(error.message, /halted/u); return true; });
    return [recorder, local];
  };
  await child(0, "status: cancelled");
  await child(1, "endpoint: blocked");
  assert.deepEqual(await both(), [false, false]);
  // Cancelled and blocked at once is still one child.
  await child(1, "status: cancelled\nendpoint: blocked");
  assert.deepEqual(await both(), [false, false]);
  await child(2, "endpoint: blocked");
  assert.deepEqual(await both(), [true, true]);
});

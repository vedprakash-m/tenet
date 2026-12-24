import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const load = (file: string) => import(pathToFileURL(path.resolve("dist", file)).href);
const api = load("views/campaign.js");

const cost = (value: number) => ({ value, unit: "usd", source: "host", status: "known" });

async function campaign() {
  const { snapshotTargets } = await api;
  return {
    id: "CP-0100",
    title: "Move to the new client",
    snapshot: snapshotTargets(["svc-c", "svc-a", "svc-b", "svc-d", "svc-a"]),
    excluded: [{ target: "svc-d", reason: "retiring" }],
    stop: { failed: 2 },
    children: [
      { work: "CP-0101", target: "svc-a", verified: true, by_hand: false, failed: false, cost: cost(2) },
      { work: "CP-0102", target: "svc-b", verified: true, by_hand: true, failed: false, cost: cost(4) },
      { work: "CP-0103", target: "svc-c", verified: false, by_hand: false, failed: true, cost: cost(3) },
      { work: "CP-0104", target: "svc-z", verified: true, by_hand: false, failed: false, cost: cost(1) },
    ],
  };
}

test("the four counts always add up to the snapshot", async () => {
  const { campaignCounts } = await api;
  const value = await campaign();
  const counts = campaignCounts(value);
  assert.deepEqual(counts, { total: 4, automated: 1, by_hand: 1, unresolved: 1, excluded: 1, outside: ["svc-z"] });
  assert.deepEqual(campaignCounts({ ...value, children: [] }),
    { total: 4, automated: 0, by_hand: 0, unresolved: 3, excluded: 1, outside: [] });
});

test("the target set is fixed when the campaign starts", async () => {
  const { campaignCounts, snapshotTargets } = await api;
  const value = await campaign();
  assert.deepEqual(snapshotTargets(["b", "a", "b"]), snapshotTargets(["a", "b"]));
  assert.throws(() => campaignCounts({ ...value,
    snapshot: { targets: [...value.snapshot.targets, "svc-e"], digest: value.snapshot.digest } }), /target set/);
});

test("the stop threshold halts", async () => {
  const { campaignHalted } = await api;
  const value = await campaign();
  assert.equal(campaignHalted(value), false);
  assert.equal(campaignHalted({ ...value, stop: { failed: 1 } }), true);
  assert.equal(campaignHalted({ ...value, stop: undefined }), false);
});

test("cost per outcome comes only from recorded costs", async () => {
  const { costPerOutcome } = await api;
  const value = await campaign();
  assert.deepEqual(costPerOutcome(value), { value: 4.5, unit: "usd", source: "host", status: "known" });
  const unknown = { value: null, unit: null, source: null, status: "unavailable" };
  const [first, ...rest] = value.children;
  assert.deepEqual(costPerOutcome({ ...value, children: [{ ...first, cost: undefined }, ...rest] }), unknown);
  assert.deepEqual(costPerOutcome({ ...value, children: [] }), unknown);
});

test("the board shows a stored campaign's counts", async () => {
  const { campaignRow } = await api;
  const { projectBoard, renderBoard } = await load("views/board.js");
  const row = campaignRow(await campaign());
  const board = projectBoard({ campaigns: [row] }, "2026-12-23T00:00:00Z");
  assert.deepEqual(board.campaigns[0].counts, { total: 4, automated: 1, by_hand: 1, unresolved: 1, excluded: 1 });
  const { markdown } = renderBoard(board);
  assert.match(markdown, /CP-0100 · 4 targets: 1 automated, 1 by hand, 1 unresolved, 1 excluded · cost per outcome 4\.5 usd/);
});

test("a threshold that is not a positive whole number halts", async () => {
  const { campaignHalted } = await api;
  const value = await campaign();
  for (const failed of [0, -1, 1.5, Number.NaN]) {
    assert.equal(campaignHalted({ ...value, children: [], stop: { failed } }), true, String(failed));
  }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { recordRun } from "../../dist/work/operations.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }) {
  const repo = await tmpRepo("cp0038-run-links");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\npaths: {records: tenet}\nchecks: {}\n");
  await repo.write("tenet/packets/CP-1234-test/packet.yaml",
    "id: CP-1234\ntitle: Test work\ntype: feature\nlane: quick\nstage: build\nstatus: active\nhistory: []\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "fixture"]);
  return repo;
}

const start = {
  actor_chain: ["runner", "command", "builder"],
  environment: { adapter: "command", host_version: "unknown", platform: "win32", tested: false, allow_untested: true, usd_cap: null },
};
const ended = { usage: null, cost: { status: "unknown", amount: null, unit: null }, state: "done", subrun_summaries: [] };

test("[AB-1] run links persist on start, steering and end without changing required fields", async (t) => {
  const repo = await fixture(t);
  const run = "00000000-0000-4000-8000-000000000001";
  const links = { session_url: "https://example.test/sessions/abc-123", preview_url: "http://localhost:4173/preview" };
  for (const [index, type, data] of [
    [0, "run.started", start], [1, "run.steered", { recovery_action: "continue" }], [2, "run.ended", ended],
  ] as const) {
    const file = `run-${index}.json`;
    await repo.write(file, JSON.stringify({ schema_version: 1, type, work: "CP-1234", by: "runner", run_id: run, seq: index, data: { ...data, ...links } }));
    const recorded = await recordRun("CP-1234", file, { cwd: repo.path });
    assert.equal(recorded.result.events.length, 1);
    const event = JSON.parse(await readFile(path.join(repo.path, "tenet/packets/CP-1234-test/events", `${recorded.result.events[0]}.json`), "utf8"));
    assert.equal(event.data.session_url, links.session_url);
    assert.equal(event.data.preview_url, links.preview_url);
  }
});

test("[AB-2] invalid and sensitive run links refuse without writing events", async (t) => {
  const repo = await fixture(t);
  for (const [index, value] of ["not-a-url", "javascript:alert(1)", "http://example.test/preview", "https://user:pass@example.test/session", "https://@example.test/session", "https://example.test/?token=abc", "https://example.test/?%74oken=abc", "https://example.test/%74oken/abc", "https://example.test/#%74oken", "https://example.test/?value=%2574oken", "https://example.test/\npath", "https://example.test/%bad%escape"].entries()) {
    const file = `invalid-${index}.json`;
    await repo.write(file, JSON.stringify({ schema_version: 1, type: "run.started", work: "CP-1234", by: "runner", run_id: `00000000-0000-4000-8000-${(index + 10).toString().padStart(12, "0")}`, seq: 0, data: { ...start, session_url: value } }));
    await assert.rejects(recordRun("CP-1234", file, { cwd: repo.path }), (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  }
});

test("[AB-7] any run-link query or fragment is refused before a durable event is written", async (t) => {
  const repo = await fixture(t);
  for (const [index, value] of ["https://example.test/?auth=abc123def456", "https://example.test/?sig=abc&X-Amz-Signature=deadbeef", "https://example.test/?key=AIzaSyABC", "https://example.test/?safe=1", "https://example.test/#fragment"].entries()) {
    const file = `query-${index}.json`;
    await repo.write(file, JSON.stringify({ schema_version: 1, type: "run.started", work: "CP-1234", by: "runner", run_id: `00000000-0000-4000-8000-${(index + 50).toString().padStart(12, "0")}`, seq: 0, data: { ...start, preview_url: value } }));
    await assert.rejects(recordRun("CP-1234", file, { cwd: repo.path }), (error: unknown) => (error as { code?: string; fix?: string }).code === "TN-WORK-AUTHORITY" && (error as { fix?: string }).fix?.includes("query") === true);
  }
});

test("[AB-10] matrix parameters and secret markers in path parts never enter durable events", async (t) => {
  const repo = await fixture(t);
  for (const [index, value] of ["https://example.test/path;sig=abc123def456", "https://example.test/path%3Bname%3Dvalue", "https://example.test/AIzaSyABC123def456ABC123def456", "https://example.test/path/token/abc", "https://example.test/path/%74oken/abc"].entries()) {
    const file = `matrix-${index}.json`;
    await repo.write(file, JSON.stringify({ schema_version: 1, type: "run.started", work: "CP-1234", by: "runner", run_id: `00000000-0000-4000-8000-${(index + 70).toString().padStart(12, "0")}`, seq: 0, data: { ...start, session_url: value } }));
    await assert.rejects(recordRun("CP-1234", file, { cwd: repo.path }), (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  }
});

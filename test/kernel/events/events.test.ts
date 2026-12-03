import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tmpRepo } from "../../helpers/tmpRepo.ts";
import { built, eventCases } from "./build.ts";

const { readEvents } = await import(built("kernel/events.js"));
const { activeLeases, overlaps } = await import(built("kernel/leases.js"));
const { GitRecords, observationFiles, readProofRecord, recordForgeEvent } = await import(built("verify/records.js"));
const { reduce } = await import(built("kernel/reduce.js"));
const { lifecycleDelivery, lifecycleDestination, observationPath, staleLifecycleDelivery } = await import(built("verify/forge.js"));
const cases = eventCases;

test("[CP-0007] one pinned batch ignores dirty files and diagnoses a mismatched event filename", async () => {
  const repo = await tmpRepo("event-blob");
  try {
    const id = "01JDF000000000000000000001";
    const dir = "tenet/packets/CP-1000-テスト/events/";
    const event = { id, prev: [], type: "work.created", work: "CP-1000", data: { station: "intake" } };
    await repo.write(dir + id + ".json", JSON.stringify(event));
    await repo.write(dir + "wrong.json", JSON.stringify(event));
    repo.git(["add", "."]);
    repo.git(["commit", "--quiet", "-m", "event snapshot"]);
    await repo.write(dir + id + ".json", "uncommitted");
    const result = await readEvents("HEAD", event.work, { cwd: repo.path });
    assert.deepEqual(result.events, [event]);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0]?.file, dir + "wrong.json");
    assert.match(result.findings[0]?.message ?? "", /\/id/);
    assert.equal(result.revision, repo.git(["rev-parse", "HEAD"]).trim());
  } finally {
    await repo.cleanup();
  }
});

test("[CP-0007] forge observations stay outside the work event stream", async () => {
  const forge = {
    repository: "org/sample", pr: 11, action: "ready_for_review", delivery: "906",
    attempt: 1, head_sha: "a".repeat(40), recorded_at: "2026-11-23T12:00:01Z", signed: false,
  };
  const path = "observations/pr-11/" + "a".repeat(64) + ".json";
  for (const reason of ["no-work-stream", "stale-forge-event", "illegal-destination"]) {
    const data = { kind: "forge-observation", schema_version: 1, data: { reason, forge } };
    assert.deepEqual(readProofRecord(path, Buffer.from(JSON.stringify(data))), {
      kind: "forge-observation", schema_version: 1, data: data.data, unknown_fields: [],
    });
  }
  assert.throws(() => readProofRecord(path, Buffer.from([0xff])), { code: "TN-SCHEMA", file: path });
  const repo = await tmpRepo("forge-observation");
  try {
    await repo.write(path, JSON.stringify({ kind: "forge-observation", schema_version: 1, data: { reason: "no-work-stream", forge } }));
    repo.git(["add", "."]);
    repo.git(["commit", "--quiet", "-m", "record only an observation"]);
    const pinned = await readEvents("HEAD", "pr-11", { cwd: repo.path, store: "records" });
    assert.deepEqual(pinned.events, []);
    assert.deepEqual(pinned.findings, []);
  } finally {
    await repo.cleanup();
  }
});


test("[CP-0007] trusted GitHub lifecycle parsing binds the payload timestamp and run metadata", () => {
  const head_sha = "a".repeat(40);
  const at = "2026-11-23T12:07:00Z";
  const payload = {
    action: "ready_for_review", number: 4, repository: { full_name: "org/demo" },
    pull_request: { head: { sha: head_sha }, updated_at: at },
  };
  assert.deepEqual(lifecycleDelivery(payload, { GITHUB_RUN_ID: "707", GITHUB_RUN_ATTEMPT: "2" }), {
    repository: "org/demo", pr: 4, action: "ready_for_review", head_sha, at, delivery: "707", attempt: 2,
  });
  assert.throws(() => lifecycleDelivery(payload, { GITHUB_RUN_ID: "707" }), /invalid trusted/);
});


test("[CP-0007] staleness uses the source timestamp and head, and equal time is left for replay", () => {
  const head_sha = "a".repeat(40);
  const at = "2026-11-23T12:07:00Z";
  const ready = { repository: "org/demo", pr: 4, action: "ready_for_review", head_sha, at, delivery: "707", attempt: 2 };
  assert.equal(lifecycleDestination(ready), "verify");
  assert.equal(lifecycleDestination({ ...ready, action: "converted_to_draft" }), "define");
  assert.equal(lifecycleDestination({ ...ready, action: "closed" }), null);
  assert.equal(lifecycleDestination({ ...ready, action: "closed", merged: true }), "integrate");
  assert.equal(staleLifecycleDelivery(ready, { head_sha, time: at }), false);
  assert.equal(staleLifecycleDelivery(ready, { head_sha, time: "2026-11-23T12:08:00Z" }), true);
  assert.equal(staleLifecycleDelivery(ready, { head_sha: "b".repeat(40), time: at }), true);
});

if (cases) {
  const json = (name: string, file: string) => JSON.parse(readFileSync(path.join(cases, name, file), "utf8"));

  test("[CP-0007 independent] n10 observation path, wire record, and exact redelivery", async () => {
    const name = "n10-forge-no-work-stream-observation";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    const initial = { tip: null, files: {} };
    const actualStore = storeFor(input.deliveries[0].pr, input.initial_events);
    const run = (delivery) => recordForgeEvent({ delivery, pack, store: actualStore, now: () => new Date(input.recorded_at) });
    const actual = await run(input.deliveries[0]);
    assert.deepEqual(actual, { recorded: expected.recorded, reason: expected.reason, observation: expected.observation });
    assert.deepEqual(await run(input.deliveries[1]), actual);
    assert.equal(actualStore.writes(), expected.observations_written);
    assert.deepEqual(stream(actualStore), []);
    const accepted = observationFiles(initial, input.deliveries[0], "no-work-stream", input.recorded_at);
    assert.deepEqual(Object.keys(accepted.files), [expected.observation_path]);
    const stored = Buffer.from(accepted.files[expected.observation_path]);
    assert.deepEqual(readProofRecord(expected.observation_path, stored), expected.read_proof_record);
    const received = { tip: "a".repeat(40), files: accepted.files };
    assert.deepEqual(observationFiles(received, input.deliveries[1], "no-work-stream", "2026-11-23T14:00:00Z"), {
      observation: accepted.observation, files: {},
    });
  });

  test("[CP-0007 independent] p08 reads alpha.0 proof, latest and rule-log data unchanged", () => {
    const name = "p08-alpha0-records-read-compat";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    assert.equal(input.records.length, expected.records.length);
    for (const [index, { path, content }] of input.records.entries()) {
      const actual = readProofRecord(path, Buffer.from(content));
      const preserved = path.endsWith(".jsonl") ? content.trimEnd().split("\n").map((line: string) => JSON.parse(line)) : JSON.parse(content);
      assert.deepEqual(actual.data, preserved);
      const { data, ...metadata } = actual;
      const evaluation = metadata.kind === "proof" ? { evaluation_id: data.evaluation_id } : {};
      assert.deepEqual({ ...metadata, ...evaluation }, expected.records[index]);
    }
  });

  test("[CP-0007 independent] p10 pinned committed event reads ignore the worktree", async () => {
    const name = "p10-read-events-batched-git-revision";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    const repo = await tmpRepo("p10");
    try {
      for (const file of input.committed_files) await repo.write(file.path, JSON.stringify(file.event));
      repo.git(["add", "."]);
      repo.git(["commit", "--quiet", "-m", "committed events"]);
      const revision = repo.git(["rev-parse", "HEAD"]).trim();
      for (const file of input.worktree_uncommitted_files) await repo.write(file.path, JSON.stringify(file.event));
      const result = await readEvents(revision, input.work, { cwd: repo.path });
      assert.equal(result.revision, revision);
      assert.deepEqual(result.events.map(({ id }: { id: string }) => id), expected.event_ids);
      assert.deepEqual(result.findings, expected.findings);
    } finally {
      await repo.cleanup();
    }
  });

  test("[CP-0007 independent] p11 active advisory leases", () => {
    const name = "p11-active-leases-and-path-overlap";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    const leases = activeLeases(input.events, input.as_of);
    assert.deepEqual(leases, expected.active_leases);
    assert.deepEqual(overlaps(leases, input.candidate_paths), expected.overlaps);
  });

  test("[CP-0007 independent] p16 lease directory prefix boundaries", () => {
    const name = "p16-alias-multi-collision-and-lease-boundary";
    const input = json(name, "input.json").scenarios[1];
    const expected = json(name, "expected.json").scenarios[1];
    const leases = activeLeases(input.events, input.as_of);
    assert.deepEqual(leases, expected.active_leases);
    assert.deepEqual(overlaps(leases, input.candidate_paths), expected.overlaps);
  });

  test("[CP-0007 independent] p15 unknown proof fields", () => {
    const name = "p15-proof-record-unknown-pointers";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    const { data, ...metadata } = readProofRecord(input.path, Buffer.from(input.content));
    assert.deepEqual(metadata, expected);
    assert.deepEqual(data, JSON.parse(input.content));
  });

  for (const name of ["n06-unsupported-legacy-version", "n08-malformed-proof-record-bytes"]) {
    test("[CP-0007 independent] " + name, () => {
      const input = json(name, "input.json");
      const expected = json(name, "expected.json");
      assert.throws(() => readProofRecord(input.path, Buffer.from(input.content)), {
        code: expected.error_code, file: expected.file ?? input.path,
      });
    });
  }
}

function storeFor(pr: number, events: readonly {id:string; type:string; prev:string[]; work:string; time?:string; data?:unknown}[]) {
  const files = Object.fromEntries(events.map((event) =>
    ["works/pr-" + pr + "/events/" + event.id + ".json", JSON.stringify(event)]));
  let tip = "start";
  let writes = 0;
  return {
    files,
    writes: () => writes,
    readForge: async () => ({ tip, files: { ...files } }),
    write: async (snap: {tip: string | null}, change: Record<string, string>) => {
      if (snap.tip !== tip) return false;
      Object.assign(files, change);
      writes += 1;
      tip = String(writes);
      return true;
    },
  };
}
const fixtureId = "01JDF000000000000000000310";
const baseEvent = {
  id: fixtureId, prev: [], type: "work.created", work: "pr-31", time: "2026-11-23T12:00:00Z",
  data: { title: "Tie proof", station: "build" },
};
const pack = { stations: ["intake", "define", "build", "verify", "integrate", "close"],
  legal_edges: [["intake", "define"], ["define", "build"], ["build", "verify"], ["verify", "integrate"], ["integrate", "close"]] };
const delivery = { repository: "org/repo", pr: 31, action: "ready_for_review", delivery: "901", attempt: 1,
  head_sha: "e".repeat(40), at: "2026-11-23T12:10:00Z" };
const now = () => new Date("2026-11-23T13:00:00Z");
function assertPinnedObservation(actual, expected) {
  assert.equal(actual.kind, expected.kind);
  assert.equal(actual.schema_version, expected.schema_version);
  assert.equal(actual.data.reason, expected.data.reason);
  for (const [key, value] of Object.entries(expected.data.forge)) assert.equal(actual.data.forge[key], value);
}

function stream(store: ReturnType<typeof storeFor>) {
  return Object.entries(store.files).filter(([filename]) => filename.startsWith("works/")).map(([, bytes]) => JSON.parse(bytes));
}

test("[CP-0007] all three observation results are persisted outside replay and redelivery reuses the result", async () => {
  const empty = storeFor(31, []);
  const rejected = await recordForgeEvent({ delivery, pack, store: empty, now });
  assert.equal(rejected.recorded, false);
  assert.equal(rejected.reason, "no-work-stream");
  assert.equal(empty.writes(), 1);
  assert.deepEqual(stream(empty), []);
  const again = await recordForgeEvent({ delivery: { ...delivery, delivery: "999", attempt: 2 }, pack,
    store: empty, now: () => new Date("2026-11-23T14:00:00Z"), current: { head_sha: "b".repeat(40) } });
  assert.deepEqual(again, rejected);
  assert.equal(empty.writes(), 1);

  const stale = storeFor(31, [baseEvent]);
  assert.equal((await recordForgeEvent({ delivery, pack, store: stale, now,
    current: { time: "2026-11-23T12:11:00Z" } })).reason, "stale-forge-event");
  assert.equal(stale.writes(), 1);
  assert.deepEqual(stream(stale), [baseEvent]);

  const illegal = storeFor(31, [{ ...baseEvent, data: { station: "intake" } }]);
  assert.equal((await recordForgeEvent({ delivery, pack, store: illegal, now })).reason, "illegal-destination");
  assert.equal(illegal.writes(), 1);
});

test("[CP-0007] an illegal equal-time sibling is held, an illegal later edge leaves the tie, and a legal edge closes it", async () => {
  const store = storeFor(31, [baseEvent]);
  const accepted = await recordForgeEvent({ delivery, pack, store, now });
  assert.ok(accepted.recorded);
  const duplicate = await recordForgeEvent({ delivery: { ...delivery, delivery: "902", attempt: 2 }, pack, store, now });
  assert.deepEqual(duplicate, accepted);
  assert.equal(store.writes(), 1);
  const draft = { ...delivery, action: "converted_to_draft", delivery: "903" };
  const tied = await recordForgeEvent({ delivery: draft, pack, store, now });
  assert.ok(tied.recorded);
  assert.deepEqual(tied.event.prev, accepted.event.prev);
  const before = reduce(stream(store), pack, delivery.at);
  assert.equal(before.justified_station, "build");
  assert.deepEqual(before.conflicts, [[accepted.event.id, tied.event.id].sort()]);
  assert.deepEqual(before.held, before.conflicts[0]);

  const illegal = await recordForgeEvent({ delivery: { ...draft, at: "2026-11-23T12:11:00Z" }, pack, store, now });
  assert.equal(illegal.recorded, false);
  assert.equal(illegal.reason, "illegal-destination");
  assert.deepEqual(reduce(stream(store), pack, "2026-11-23T12:11:00Z").conflicts, before.conflicts);

  const later = { ...delivery, delivery: "904", at: "2026-11-23T12:12:00Z" };
  const settled = await recordForgeEvent({ delivery: later, pack, store, now });
  assert.ok(settled.recorded);
  assert.deepEqual(settled.event.prev, before.conflicts[0]);
  const replay = reduce(stream(store), pack, later.at);
  assert.equal(replay.justified_station, "verify");
  assert.deepEqual(replay.conflicts, []);
  assert.deepEqual(replay.held, []);
});


test("[CP-0007] recorder writes an observation to the actual records ref without opening a work stream", async () => {
  const origin = await tmpRepo("forge-records-origin");
  const checkout = await tmpRepo("forge-records-checkout");
  try {
    origin.git(["config", "--local", "core.longpaths", "true"]);
    checkout.git(["config", "--local", "core.longpaths", "true"]);
    checkout.git(["remote", "add", "origin", origin.path]);
    const store = new GitRecords(checkout.path);
    const first = await recordForgeEvent({ delivery, pack, store, now });
    assert.equal(first.recorded, false);
    const files = origin.git(["ls-tree", "-r", "--name-only", "refs/tenet/records"]).trim().split("\n");
    assert.deepEqual(files, [observationPath(delivery)]);
    const snapshot = await store.read(["proof/pr-31/latest", files[0]]);
    assert.deepEqual(Object.keys(snapshot.files), files);
    const tip = origin.git(["rev-parse", "refs/tenet/records"]).trim();
    const repeat = await recordForgeEvent({ delivery: { ...delivery, attempt: 2 }, pack, store, now });
    assert.deepEqual(repeat, first);
    assert.equal(origin.git(["rev-parse", "refs/tenet/records"]).trim(), tip);
    const read = readProofRecord(files[0], Buffer.from(origin.git(["show", tip + ":" + files[0]])));
    assert.equal(read.data.reason, "no-work-stream");
  } finally {
    await checkout.cleanup();
    await origin.cleanup();
  }
});

if (cases) {
  const json = (name: string, file: string) => JSON.parse(readFileSync(path.join(cases, name, file), "utf8"));
  test("[CP-0007 independent inputs] n07 uses the approved false observation result and preserves the pinned paths", async () => {
    const name = "n07-stale-forge-timestamp-and-illegal-destination";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json").scenarios;
    for (const [index, scenario] of input.scenarios.entries()) {
      const delivery = scenario.observation;
      const store = storeFor(delivery.pr, [{ ...baseEvent, work: "pr-" + delivery.pr,
        data: { station: scenario.work_station ?? "build" } }]);
      const result = await recordForgeEvent({ delivery, pack: scenario.pack ?? pack, store, now,
        current: { head_sha: delivery.current_head_sha, time: delivery.current_head_time } });
      assert.equal(result.recorded, expected[index].recorded);
      assert.equal(result.reason, expected[index].reason);
      assert.ok(store.files[expected[index].observation_path]);
      assertPinnedObservation(result.observation, expected[index].observation);
      assert.equal(stream(store).length, 1);
    }
  });

  test("[CP-0007 independent] p14 exact and cross-run deliveries reuse the event binding", async () => {
    const name = "p14-forge-redelivery-and-tied-observations";
    const scenario = json(name, "input.json").scenarios[0];
    const first = scenario.observations[0];
    const expected = json(name, "expected.json").scenarios[0];
    const stored = storeFor(first.pr, [{ ...baseEvent, work: "pr-" + first.pr }]);
    const results = [];
    for (const delivery of scenario.observations) results.push(await recordForgeEvent({ delivery, pack, store: stored, now }));
    assert.equal(stored.writes(), expected.events_recorded);
    assert.ok(results.every((value) => value.recorded));
    for (const result of results.slice(1)) assert.deepEqual(result, results[0]);
    const actual = results[0].event.data.forge;
    for (const [key, value] of Object.entries(expected.forge)) assert.equal(actual[key], value);
  });


  test("[CP-0007 independent] n05 retains stale forge input without starting work", async () => {
    const name = "n05-stale-forge-and-incomplete-resolve";
    const { stale_forge: entry } = json(name, "input.json");
    const { stale_forge: expected } = json(name, "expected.json");
    const store = storeFor(entry.pr, []);
    const actual = await recordForgeEvent({ delivery: entry, pack, store, now,
      current: { head_sha: entry.current_head_sha } });
    assert.equal(actual.recorded, expected.recorded);
    assert.equal(actual.reason, expected.reason);
    assert.ok(store.files[observationPath(entry)]);
    assert.deepEqual(stream(store), []);
  });

  test("[CP-0007 independent] p14 equal-time deliveries preserve both heads", async () => {
    const name = "p14-forge-redelivery-and-tied-observations";
    const { scenarios: [, input] } = json(name, "input.json");
    const { scenarios: [, expected] } = json(name, "expected.json");
    const store = storeFor(input.observations[0].pr, input.initial_events);
    const outcomes = [];
    for (const delivery of input.observations) {
      outcomes.push(await recordForgeEvent({ delivery, pack: input.pack, store, now }));
    }
    assert.ok(outcomes.every((value) => value.recorded));
    assert.equal(store.writes(), expected.events_recorded);
    for (const outcome of outcomes) assert.deepEqual(outcome.event.prev, expected.same_prev);
    const replay = reduce(stream(store), input.pack, input.observations.at(-1).at);
    assert.equal(replay.justified_station, expected.kept_station);
    assert.equal(replay.conflicts.length, expected.conflicts_count);
    assert.equal(replay.conflicts[0].length, expected.conflict_heads_count);
    assert.deepEqual(replay.held, outcomes.map(({ event }) => event.id).sort());
  });

  test("[CP-0007 independent] p17 persists sibling conflicts and closes them with a later causal head", async () => {
    const name = "p17-forge-tie-conflict-and-later-resolution";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    const [first, tie, illegal, later] = input.deliveries;
    assert.equal(input.deliveries.length, 4);
    const store = storeFor(first.pr, input.initial_events);
    const apply = (value) => recordForgeEvent({ delivery: value, pack: input.pack, store, now });
    const one = await apply(first);
    assert.equal(one.recorded, expected.after_initial.recorded);
    assert.deepEqual(one.event.prev, expected.after_initial.prev);
    const initial = reduce(stream(store), input.pack, first.at);
    assert.equal(initial.justified_station, expected.after_initial.station);
    assert.deepEqual(initial.conflicts, expected.after_initial.conflicts);

    const two = await apply(tie);
    assert.equal(two.recorded, expected.after_tie_conflict.recorded);
    const held = reduce(stream(store), input.pack, tie.at);
    assert.deepEqual(two.event.prev, expected.after_tie_conflict.same_prev);
    assert.equal(held.conflicts.length, expected.after_tie_conflict.conflicts_count);
    assert.equal(held.conflicts[0].length, expected.after_tie_conflict.conflict_heads_count);
    assert.deepEqual(held.held, [one.event.id, two.event.id].sort());
    assert.equal(held.justified_station, expected.after_tie_conflict.kept_station);

    const three = await apply(illegal);
    assert.equal(three.recorded, expected.after_later_illegal.recorded);
    assert.equal(three.reason, expected.after_later_illegal.reason);
    assert.ok(store.files[observationPath(illegal)]);
    const unchanged = reduce(stream(store), input.pack, illegal.at);
    assert.equal(unchanged.justified_station, expected.after_later_illegal.kept_station);
    assert.deepEqual(unchanged.conflicts, held.conflicts);
    assert.equal(stream(store).length, 3);

    const four = await apply(later);
    assert.equal(four.recorded, expected.after_later_event.recorded);
    assert.deepEqual(four.event.prev, held.conflicts[0]);
    assert.equal(four.event.prev.length, expected.after_later_event.prev_heads_count);
    const resolved = reduce(stream(store), input.pack, later.at);
    assert.equal(resolved.justified_station, expected.after_later_event.station);
    assert.deepEqual(resolved.conflicts, expected.after_later_event.conflicts);
    assert.deepEqual(resolved.held, []);
  });

  test("[CP-0007 independent inputs] p06 applies the approved observation-only projection after Verify", async () => {
    const name = "p06-forge-observations-ready-draft-merged-closed";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    const [ready, draft, merged, closed] = input.observations;
    const withStation = (pr, station) => storeFor(pr, [{ ...baseEvent, work: "pr-" + pr, data: { station } }]);
    const readyStore = withStation(ready.pr, "build");
    const first = await recordForgeEvent({ delivery: ready, pack, store: readyStore, now });
    assert.ok(first.recorded);
    assert.equal(first.event.type, expected.observations[0].type);
    const observation = await recordForgeEvent({ delivery: draft, pack, store: readyStore, now });
    assert.equal(observation.recorded, expected.observations[1].recorded);
    assert.equal(observation.reason, expected.observations[1].reason);
    assert.ok(readyStore.files[expected.observations[1].observation_path]);
    assertPinnedObservation(observation.observation, expected.observations[1].observation);
    assert.equal(reduce(stream(readyStore), pack, draft.at).justified_station, expected.observations[1].station);
    for (const [index, close] of [merged, closed].entries()) {
      const store = withStation(close.pr, "verify");
      const result = await recordForgeEvent({ delivery: close, pack, store, now });
      assert.ok(result.recorded);
      assert.equal(result.event.type, expected.observations[index + 2].type);
      assert.equal(result.event.data.endpoint, expected.observations[index + 2].endpoint);
    }
  });
}

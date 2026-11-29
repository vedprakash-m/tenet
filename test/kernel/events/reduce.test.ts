import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tmpRepo } from "../../helpers/tmpRepo.ts";
import { built } from "./build.ts";

const { readEvents } = await import(built("kernel/events.js"));
const { reduce, replayWorkGraph } = await import(built("kernel/reduce.js"));
const { activeLeases } = await import(built("kernel/leases.js"));
const cases = process.env.TENET_EVENTS_CASES_DIR;

function eventId(index: number): string {
  return "01JDF" + String(index).padStart(21, "0");
}

test("[CP-0007] 10,000 committed events use one blob batch and match in-memory replay", async () => {
  const repo = await tmpRepo("event-scale");
  const trace = path.join(repo.path, "git-trace.json");
  const oldTrace = process.env.GIT_TRACE2_EVENT;
  try {
    const work = "CP-1008";
    const root = "tenet/packets/" + work + "-scale/events/";
    const events = Array.from({ length: 10_000 }, (_, index) => ({
      id: eventId(index),
      work,
      prev: index === 0 ? [] : [eventId(index - 1)],
      type: index === 0 ? "work.created" : "work.changed",
      data: index === 0 ? { station: "intake" } : { priority: index % 2 === 0 ? "standard" : "background" },
    }));
    for (const event of events) await repo.write(root + event.id + ".json", JSON.stringify(event));
    repo.git(["add", "."]);
    repo.git(["commit", "--quiet", "-m", "event scale fixture"]);
    process.env.GIT_TRACE2_EVENT = trace;
    const committed = await readEvents("HEAD", work, { cwd: repo.path });
    assert.deepEqual(committed.findings, []);
    assert.equal(committed.events.length, 10_000);

    const eventsTrace = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const commands = eventsTrace.filter(({ event, argv }) => event === "start" && Array.isArray(argv));
    assert.equal(commands.length, 3);
    assert.equal(commands.filter(({ argv }) => argv.includes("cat-file") && argv.includes("--batch")).length, 1);

    const asOf = "2026-11-23T12:00:00Z";
    const memory = replayWorkGraph(events, work, {}, asOf);
    const persisted = replayWorkGraph(committed.events, work, {}, asOf);
    assert.deepEqual(persisted, memory);
    assert.equal(persisted.applied.length, 10_000);
    assert.equal(persisted.held.length, 0);
  } finally {
    if (oldTrace === undefined) delete process.env.GIT_TRACE2_EVENT;
    else process.env.GIT_TRACE2_EVENT = oldTrace;
    await repo.cleanup();
  }
});

if (cases) {
  const json = (name: string, file: string) => JSON.parse(readFileSync(path.join(cases, name, file), "utf8"));
  const names = [
    "p02-reduce-linear-and-merge-disjoint", "p03-reduce-permutation-and-idempotent-dup",
    "p12-claim-stated-and-work-closed-conflicts", "p13-delayed-parent-unlocks-orphan-chain",
    "n01-duplicate-id-distinct-content", "n02-missing-predecessor-and-orphan-chain",
    "n04-no-creation-and-competing-creations",
  ];
  function compare(input, expected) {
    const work = input.events[0]?.work;
    const instant = input.as_of ?? "2026-11-23T12:15:00Z";
    const result = replayWorkGraph(input.events, work, input.pack ?? {}, instant);
    const actual = { ...result, finding_codes: result.findings.map(({ code }) => code) };
    for (const [key, value] of Object.entries(expected)) {
      if (key !== "name") assert.deepEqual(actual[key], value, key);
    }
    const reversed = replayWorkGraph([...input.events].reverse(), work, input.pack ?? {}, instant);
    assert.deepEqual(reversed, result);
  }
  for (const name of names) {
    test("[CP-0007 independent] " + name, () => {
      const input = json(name, "input.json");
      const expected = json(name, "expected.json");
      if (input.scenarios) {
        for (const [index, scenario] of input.scenarios.entries()) compare(scenario, expected.scenarios[index]);
      } else compare(input, expected);
    });
  }

  test("[CP-0007 independent] n09 holds a self-linked event and its dependent", () => {
    const name = "n09-dirty-working-tree-and-self-link";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    compare(input.scenarios[1], expected.scenarios[1]);
  });

  test("[CP-0007 independent] p07 tentative station cannot justify replay and flips at the deadline", () => {
    const name = "p07-tentative-move-and-advisory-leases";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    for (const row of expected.evaluations) {
      const result = replayWorkGraph(input.events, input.events[0].work, { pending_hours: input.pending_hours }, row.as_of);
      assert.equal(result.justified_station, row.justified_station);
      assert.deepEqual(result.tentative_moves.map(({ time, ...move }) => move), row.tentative_moves);
      assert.deepEqual(activeLeases(input.events, row.as_of), row.active_leases);
    }
  });
}

if (cases) {
  const json = (name: string, file: string) => JSON.parse(readFileSync(path.join(cases, name, file), "utf8"));
  for (const name of ["p04-reduce-conflict-and-resolve", "p05-reduce-resolve-then-reopen"]) {
    test("[CP-0007 independent] " + name + " with pinned resolve IDs", () => {
      const input = json(name, "input.json");
      const expected = json(name, "expected.json");
      const ids: string[] = input.context.eligible_resolve_ids;
      assert.ok(ids.length > 0);
      const accepted = reduce(input.events, input.pack, input.as_of, { eligibleResolveIds: ids });
      for (const [k, v] of Object.entries(expected)) assert.deepEqual(accepted[k], v, k);
      const denied = reduce(input.events, input.pack, input.as_of);
      for (const id of new Set(ids)) assert.ok(denied.held.includes(id));
    });
  }

  test("[CP-0007 independent inputs] n03 mixed work selection and ordered cross-work findings", () => {
    const name = "n03-cycle-and-cross-work-edge";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    assert.throws(() => reduce(input.events, input.pack, input.as_of), /work is required/);
    const context = input.context;
    const actual = reduce(input.events, input.pack, input.as_of, context);
    assert.deepEqual(reduce([...input.events].reverse(), input.pack, input.as_of, context), actual);
    for (const key of ["state", "applied", "held"]) assert.deepEqual(actual[key], expected[key]);
    assert.deepEqual(actual.findings.map(({ code }) => code), [...expected.finding_codes].sort());
  });

  test("[CP-0007 independent] n05 eligible but incomplete resolve stays held", () => {
    const name = "n05-stale-forge-and-incomplete-resolve";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json").incomplete_resolve;
    const events = input.incomplete_resolve_events;
    const result = reduce(events, {}, "2026-11-23T12:10:00Z", {
      eligibleResolveIds: events.filter((event) => event.type === "decision.made").map(({ id }) => id),
    });
    assert.deepEqual(result.held, expected.held);
    assert.deepEqual(result.conflicts, expected.conflicts);
    assert.deepEqual(result.findings.map(({ code }) => code), expected.finding_codes);
  });
}

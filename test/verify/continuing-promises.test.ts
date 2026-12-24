import assert from "node:assert/strict";
import { test } from "node:test";
import { continuingPromiseImpact, projectContinuingPromise } from "../../dist/verify/continuing-promises.js";
import type { PromiseObservation } from "../../dist/verify/continuing-promises.js";

const promotedAt = "2026-12-01T00:00:00Z";
const later = "2026-12-02T00:00:00Z";
const latest = "2026-12-03T00:00:00Z";
const subsequent = "2026-12-04T00:00:00Z";
const promise = { id: "promise-1", promotedAt };
const failure = { id: "check-1", promiseId: promise.id, observedAt: later, kind: "failure" } as const;

for (const kind of ["failure", "escape", "incident", "failed-audit"] as const) {
  test(`a later ${kind} defeats the promise`, () => {
    assert.deepEqual(projectContinuingPromise(promise, [{ ...failure, kind }], latest), {
      state: "defeated",
      since: later,
      observations: [failure.id],
    });
  });
}

test("ignores older, other-promise and future observations", () => {
  const observations = [
    { ...failure, id: "old", observedAt: promotedAt },
    { ...failure, id: "other", promiseId: "another-promise" },
    { ...failure, id: "future", observedAt: subsequent },
  ];
  assert.deepEqual(projectContinuingPromise(promise, observations, latest), {
    state: "held",
    since: promotedAt,
    observations: [],
  });
});

test("only a later admitted restoration clears a defeat", () => {
  const restore = { ...failure, id: "restore-1", observedAt: latest, kind: "restore" } as const;
  assert.deepEqual(projectContinuingPromise(promise, [restore, failure], latest), {
    state: "held",
    since: latest,
    observations: [restore.id],
  });
  assert.deepEqual(projectContinuingPromise(promise, [failure, { ...restore, observedAt: later }], latest), {
    state: "defeated",
    since: later,
    observations: [failure.id],
  });
});

test("deduplicates redelivery and projects the same result in either order", () => {
  const facts: PromiseObservation[] = [
    { ...failure, id: "audit-1", kind: "failed-audit" },
    failure,
    failure,
  ];
  const result = { state: "defeated", since: later, observations: ["audit-1", "check-1"] };
  assert.deepEqual(projectContinuingPromise(promise, facts, latest), result);
  assert.deepEqual(projectContinuingPromise(promise, facts.toReversed(), latest), result);
});

test("rejects unusable clocks and incompatible observations with the same ID", () => {
  assert.throws(() => projectContinuingPromise(promise, [failure], "invalid"), RangeError);
  assert.throws(() => projectContinuingPromise(promise, [{ ...failure, observedAt: "invalid" }], latest), RangeError);
  assert.throws(() =>
    projectContinuingPromise(promise, [failure, { ...failure, kind: "restore" }], latest),
  /conflicting observation/);
});

test("uses changed paths including the pre-rename path, and declared dependencies", () => {
  const scope = { paths: ["src/owned/**"], area: { name: "core", dependencyPaths: ["src/shared/**"] } };
  assert.equal(continuingPromiseImpact(scope, { paths: ["src/shared/math.ts"] }), "affected");
  assert.equal(continuingPromiseImpact(scope, { before: "src/owned/a.ts", after: "archive/a.ts" }), "affected");
  assert.equal(continuingPromiseImpact(scope, { paths: ["src/elsewhere.ts"], areas: ["core"] }), "unaffected");
});

test("uses the entire area when it declares no dependencies", () => {
  const scope = { paths: ["src/owned/**"], area: { name: "core" } };
  assert.equal(continuingPromiseImpact(scope, { paths: ["src/elsewhere.ts"], areas: ["core"] }), "affected");
  assert.equal(continuingPromiseImpact(scope, { paths: ["src/elsewhere.ts"], areas: ["docs"] }), "unaffected");
  assert.equal(continuingPromiseImpact(scope, { paths: ["src/elsewhere.ts"] }), "unknown");
  assert.equal(continuingPromiseImpact(scope, { areas: ["docs"] }), "unknown");
  assert.equal(continuingPromiseImpact(scope, { paths: [], areas: [] }), "unaffected");
  assert.equal(continuingPromiseImpact({}, { paths: ["src/elsewhere.ts"] }), "unknown");
});

test("keeps the start and all contradictions of an unrestored defeat", () => {
  const second = { ...failure, id: "check-2", observedAt: latest };
  assert.deepEqual(projectContinuingPromise(promise, [second, failure], latest), {
    state: "defeated",
    since: later,
    observations: [failure.id, second.id],
  });
});

test("a repeated restoration leaves the held transition at its original instant", () => {
  const restore = { ...failure, id: "restore-1", observedAt: latest, kind: "restore" } as const;
  const repeated = { ...restore, id: "restore-2", observedAt: subsequent };
  assert.deepEqual(projectContinuingPromise(promise, [repeated, restore, failure], subsequent), {
    state: "held",
    since: latest,
    observations: [restore.id],
  });
});

test("rejects UTC rollover, missing zone, and loose date formats", () => {
  for (const observedAt of ["2026-02-30T00:00:00Z", "2026-12-01T10:00:00", "March 1 2026", "2026"]) {
    assert.throws(() => projectContinuingPromise(promise, [{ ...failure, observedAt }], latest), RangeError);
  }
});

test("refuses conflicting copies across the as-of boundary", () => {
  const future = { ...failure, observedAt: subsequent };
  assert.throws(() => projectContinuingPromise(promise, [future, failure], latest), /conflicting observation/);
});

test("requires a positive path selector or area to compute absence of impact", () => {
  assert.equal(continuingPromiseImpact({ paths: ["!src/**"] }, { paths: ["src/a.ts"] }), "unknown");
});

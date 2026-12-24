import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { buildVerify, emptyDeps } from "./build.ts";

buildVerify();
const { expressGrant, expressLine, readExpressChange } = await import("../../dist/verify/express.js");
const { record } = await import("../../dist/verify/record.js");
const { decodeBundle } = await import("../../dist/verify/bundle.js");
const { GitHubForge } = await import("../../dist/verify/forge.js");
const { sha256 } = await import("../../dist/core/hash.js");
const { validate } = await import("../../dist/core/schema.js");

const at = "2026-11-23T10:00:00Z";
const limits = { max_files: 3, max_lines: 20, per_area_daily: 2 };
const policy = (extra: Record<string, unknown> = {}) => ({
  level: "observe", paths: { records: "tenet" }, express: limits,
  areas: { web: { paths: ["web/**"] }, api: { paths: ["api/**"] } }, ...extra,
});
const card = (extra: Record<string, unknown> = {}) => ({
  tested: { commit: "a".repeat(40), head: "a".repeat(40), base: "b".repeat(40), kind: "head" },
  tests: { report: "ok", total: 1, passed: 1, failed: 0, skipped: 0, failing: [] },
  weakening: { found: false, by: [], not_checked: [] }, protected: [], workflow_changed: false,
  blessings_changed: [], deltas: [], rules: [], degraded: [], items: [], ...extra,
});
const file = (path: string, lines: number | null = 2, special = false) => ({ path, lines, special });

function store(files: Record<string, string> = {}) {
  return {
    files,
    async read(paths: string[]) {
      return { tip: "t", files: Object.fromEntries(paths.filter((name) => name in files).map((name) => [name, files[name] as string])) };
    },
    async write(_snapshot: unknown, changed: Record<string, string>) { Object.assign(files, changed); return true; },
  };
}

function ask(extra: Record<string, unknown> = {}) {
  return expressGrant({
    policy: policy(), change: { files: [file("web/page.ts")] }, card: card(),
    checks: [{ name: "unit", outcome: "success", exit_code: 0 }],
    run: { startedAt: at, conclusion: "success" }, signed: false, pr: 1, state: "open", store: store(),
    wait: async () => {}, ...extra,
  });
}

test("express is granted within the limits and labelled advisory below verify", async () => {
  const grant = await ask();
  assert.equal(grant.granted, true, grant.reasons.join());
  assert.equal(grant.advisory, true);
  assert.deepEqual(grant.areas, [{ area: "web", count: 1, limit: 2 }]);
  assert.match(expressLine(grant), /^Express: granted · advisory · ends at checked, before merge · web 1\/2 today$/);
});

test("from verify the grant needs the signing attest job", async () => {
  const unsigned = await ask({ policy: policy({ level: "verify" }) });
  assert.equal(unsigned.granted, false);
  const signed = await ask({ policy: policy({ level: "verify" }), signed: true });
  assert.equal(signed.granted, true);
  assert.equal(signed.advisory, false);
});

test("denied paths, including configuration, data and flags, are refused", async () => {
  for (const path of ["web/settings.json", "web/app.yaml", "data/rows.csv", "web/config/limits.ts", "web/flags/new.ts",
    "web/featureFlags.ts", "db/migrations/1.sql", ".env.local", "tenet.yaml", ".github/workflows/ci.yml",
    "tenet/packets/CP-0001/packet.yaml", "Dockerfile", "web/vite.config.ts"]) {
    const grant = await ask({ change: { files: [file(path)] } });
    assert.equal(grant.granted, false, path);
    assert.match(grant.reasons.join(), /denied path/, path);
  }
  const project = await ask({ policy: policy({ express: { ...limits, denied: ["web/**"] } }) });
  assert.equal(project.granted, false);
});

test("size limits, unreadable input and failed claims refuse", async () => {
  const refused: Array<[Record<string, unknown>, RegExp]> = [
    [{ change: { files: [file("web/a.ts"), file("web/b.ts"), file("web/c.ts"), file("web/d.ts")] } }, /4 files/],
    [{ change: { files: [file("web/a.ts", 21)] } }, /21 lines/],
    [{ change: { files: [file("web/a.ts", null)] } }, /line count/],
    [{ change: { files: [file("web/link", 1, true)] } }, /link or submodule/],
    [{ change: undefined }, /could not be read/],
    [{ change: { files: [] } }, /no changed files/],
    [{ card: card({ degraded: ["waiting for tests"] }) }, /waiting for tests/],
    [{ card: card({ rules: [{ rule: "acceptance-passed", reason: "no acceptance items" }] }) }, /no acceptance items/],
    [{ card: card({ tests: { report: "missing", total: 0, failed: 0 } }) }, /test report/],
    [{ card: card({ weakening: { found: true, by: [], not_checked: [] } }) }, /weakening/],
    [{ card: card({ protected: ["x"] }) }, /protected/],
    [{ card: card({ deltas: [{ doc: "d" }] }) }, /specification/],
    [{ run: { startedAt: at } }, /run did not succeed/],
    [{ checks: [] }, /no check results/],
    [{ policy: policy({ lane_checks: { express: ["lint"] } }) }, /lint/],
    [{ store: { read: async () => { throw new Error("offline"); }, write: async () => true } }, /daily count/],
    [{ store: { read: async () => ({ tip: null, files: {} }), write: async () => false } }, /daily count/],
    [{ store: store({ "express/2026-11-23.jsonl": "not json\n" }) }, /daily count/],
  ];
  for (const [extra, reason] of refused) {
    const grant = await ask(extra);
    assert.equal(grant.granted, false, String(reason));
    assert.match(grant.reasons.join(), reason);
  }
});

test("daily counts are per area and per pull request", async () => {
  const records = store();
  const on = (pr: number, path: string, head = String(pr).repeat(40)) => ask({
    pr, store: records, change: { files: [file(path)] }, card: card({ tested: { head, commit: head } }),
  });
  assert.equal((await on(1, "web/a.ts")).granted, true);
  const second = await on(2, "web/a.ts");
  assert.deepEqual(second.areas, [{ area: "web", count: 2, limit: 2 }]);
  const third = await on(3, "web/a.ts");
  assert.equal(third.granted, false);
  assert.match(third.reasons.join(), /web reached its limit of 2 today/);
  assert.equal((await on(4, "api/a.ts")).granted, true);
  assert.equal((await on(5, "other.ts")).areas[0]?.area, "(no area)");
  assert.equal((await on(1, "web/a.ts", "e".repeat(40))).granted, true, "a second push uses no second slot");
  assert.deepEqual(await on(2, "web/a.ts"), second, "a redelivery reads the same");
});

test("the change is read from Git with line counts and special entries", async () => {
  const repo = await tmpRepo("express-change");
  try {
    await repo.write("a.ts", "one\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
    const base = repo.git(["rev-parse", "HEAD"]).trim();
    await repo.write("a.ts", "two\n"); await repo.write("b.bin", new Uint8Array([0, 1, 2]));
    repo.git(["add", "."]);
    const blob = repo.git(["hash-object", "-w", "--stdin"], "a.ts").trim();
    repo.git(["update-index", "--add", "--cacheinfo", `120000,${blob},link`]);
    repo.git(["commit", "-qm", "head"]);
    const change = await readExpressChange(base, repo.git(["rev-parse", "HEAD"]).trim(), repo.path);
    assert.deepEqual(change.files.map((item: { path: string; lines: number | null; special: boolean }) =>
      [item.path, item.lines, item.special]), [["a.ts", 2, false], ["b.bin", null, false], ["link", 1, true]]);
    await assert.rejects(readExpressChange("0".repeat(40), base, repo.path));
  } finally { await repo.cleanup(); }
});

test("the express key is optional and needs all three limits", () => {
  const base = { standard: "~0.1", paths: { records: "tenet" }, level: "observe" };
  assert.equal(validate("tenet-yaml", { ...base, express: limits }).ok, true);
  assert.equal(validate("tenet-yaml", { ...base, express: { max_files: 1, max_lines: 1 } }).ok, false);
  assert.equal(validate("tenet-yaml", { ...base, express: { ...limits, allow: ["**"] } }).ok, false);
});

test("the forge adapter carries only an explicit open or closed state", async () => {
  const read = async (extra: Record<string, unknown>) => new GitHubForge("fixture/checkout", async () => ({ status: 200,
    data: { number: 7, head: { sha: "a".repeat(40) }, base: { sha: "b".repeat(40) }, body: "", ...extra } }))
    .getPullRequest(7);
  assert.equal((await read({ state: "open" })).state, "open");
  assert.equal((await read({ state: "closed" })).state, "closed");
  for (const extra of [{}, { state: "OPEN" }, { state: "draft" }, { state: true }]) {
    assert.equal(Object.hasOwn(await read(extra), "state"), false, JSON.stringify(extra));
  }
});

test("the recorder grants only on an open pull request of a project that configures express", async () => {
  const repo = await tmpRepo("express-record");
  try {
    await repo.write("README.md", "baseline\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
    const base = repo.git(["rev-parse", "HEAD"]).trim();
    await repo.write("test/retry.test.ts", 'test("[AB-1] retry once", () => {});\n');
    repo.git(["add", "."]); repo.git(["commit", "-qm", "head"]);
    const head = repo.git(["rev-parse", "HEAD"]).trim();
    const report = Buffer.from('<testsuite><testcase name="[AB-1] retry once"/></testsuite>');
    const data = decodeBundle(new Map([["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1, "x-repository": "fixture/checkout",
      run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
      tested: { commit: head, head, base, kind: "head" },
      checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 2, report: "report.xml",
        report_sha256: sha256(report), inputs: [] }],
    }))], ["report.xml", report]]));
    const run = { id: "42", attempt: 1, workflow: "Tenet tests", head, repository: "fixture/checkout",
      startedAt: at, conclusion: "success" };
    const settings = { level: "observe", specs: { id_prefix: "C" }, checks: { unit: { report: "junit" } } };
    for (const [configured, kind] of [[true, "open"], [false, "open"], [true, "closed"], [true, "merged"],
      [true, "missing"]] as const) {
      const merged = kind === "merged";
      const records = store();
      const pull = { number: 7, head, base, body: "## Acceptance\n- [AB-1] retry once\n",
        ...(kind === "missing" ? {} : { state: kind === "open" ? "open" as const : "closed" as const }),
        ...(merged ? { mergedAt: at, mergeCommit: "c".repeat(40) } : {}) };
      const result = await record({ kind: "workflow_run", repository: "fixture/checkout", run, base }, {
        ...emptyDeps, verifyLock: async () => {},
        policy: async () => configured ? { ...settings, express: limits } : settings,
        specification: async () => ({ blessed: true, requirements: [], blessings_changed: [] }),
      }, {
        cwd: repo.path, version: "0.0.0", now: () => new Date(at), render: () => "summary",
        checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
        policyBlob: async () => "blob",
        forge: {
          findPullRequests: async () => [pull], getPullRequest: async () => pull, latestRun: async () => run,
          downloadBundles: async () => ({ bundles: [data], total: 1, missing: 0, artifacts: [] }),
          upsertCheckRun: async () => {},
        },
        records,
      });
      const counted = Object.keys(records.files).some((name) => name.startsWith("express/"));
      const grant = result.card["x-express"];
      if (configured && kind === "open") {
        assert.equal(grant?.granted, true, JSON.stringify(grant));
        assert.equal(counted, true);
      } else if (configured && !merged) {
        assert.equal(grant?.granted, false, kind);
        assert.match(grant.reasons.join(), /not known to be open/, kind);
        assert.deepEqual(grant.areas, [], kind);
        assert.equal(counted, false, kind);
      } else {
        assert.equal(grant, undefined, kind);
        assert.equal(counted, false, kind);
      }
    }
  } finally { await repo.cleanup(); }
});

test("one damaged line in the daily count refuses express and writes nothing", async () => {
  const day = "express/2026-11-23.jsonl";
  const good = { pr: 2, head: "c".repeat(40), areas: { web: 1 } };
  const bad: unknown[] = [
    null, [], "line", 3,
    { ...good, pr: 0 }, { ...good, pr: -1 }, { ...good, pr: 1.5 }, { ...good, pr: "2" },
    { ...good, head: "" }, { ...good, head: "abc" }, { ...good, head: 7 },
    { ...good, areas: null }, { ...good, areas: [] }, { ...good, areas: ["web"] }, { ...good, areas: {} },
    { ...good, areas: { "": 1 } }, { ...good, areas: { web: -10 } }, { ...good, areas: { web: 0 } },
    { ...good, areas: { web: "1" } }, { ...good, areas: { web: null } }, { ...good, areas: { web: 1.5 } },
    { ...good, more: true }, { pr: 2, head: good.head },
  ];
  const own = { pr: 1, head: "a".repeat(40), areas: { web: 1 } };
  const texts = [
    ...bad.map((line) => `${JSON.stringify(line)}\n`),
    // A good line for this very push does not excuse a bad one after it.
    `${JSON.stringify(own)}\n${JSON.stringify({ ...good, areas: { web: -10 } })}\n`,
    // Two lines for one push that disagree.
    `${JSON.stringify(own)}\n${JSON.stringify({ ...own, areas: { web: 2 } })}\n`,
    // Cut short: appending to it would damage the next line too.
    JSON.stringify(good),
  ];
  for (const text of texts) {
    const records = store({ [day]: text });
    const grant = await ask({ store: records });
    assert.equal(grant.granted, false, text);
    assert.match(grant.reasons.join(), /daily count/, text);
    assert.deepEqual(grant.areas, [], text);
    assert.equal(records.files[day], text, text);
  }
});

test("repeated identical lines and a later push of one pull request stay readable", async () => {
  const line = JSON.stringify({ pr: 2, head: "c".repeat(40), areas: { web: 1 } });
  const later = JSON.stringify({ pr: 2, head: "d".repeat(64), areas: { web: 2 } });
  const grant = await ask({ store: store({ "express/2026-11-23.jsonl": `${line}\n${line}\n${later}\n` }) });
  assert.equal(grant.granted, true, grant.reasons.join());
  assert.deepEqual(grant.areas, [{ area: "web", count: 2, limit: 2 }]);
});

import assert from "node:assert/strict";
import { cp, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { run } from "../../dist/cli.js";
import { sha256 } from "../../dist/core/hash.js";
import { workAssign, workResult } from "../../dist/work/assignments.js";
import { writeFixHints } from "../../dist/verify/fix-hints-file.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

// npm test builds dist once before any test runs.
const now = () => new Date("2026-12-11T10:00:00Z");

// The check is steered by an untracked file, so tracked files stay clean between runs.
const lint = `import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const mode = readFileSync("mode.txt", "utf8").trim();
const report = ".tenet/reports/lint.sarif";
mkdirSync(".tenet/reports", { recursive: true });
if (mode === "broken") { rmSync(report, { force: true }); process.exit(1); }
const results = mode === "clean" ? [] : [{ ruleId: "no-any", message: { text: "use a type" },
  locations: [{ physicalLocation: { artifactLocation: { uri: "src/feature.ts" }, region: { startLine: 1 } } }] }];
writeFileSync(report, JSON.stringify({ version: "2.1.0", runs: [{ properties: { scope_digest: "sha256:" + "a".repeat(64),
  coverage: { complete: true, analyzed_paths: ["src/feature.ts"] } }, results }] }));
`;

async function fixture() {
  const repo = await tmpRepo("fix-hints-cli");
  await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  await repo.write("tenet.yaml", [
    "standard: 0.1.0-alpha.0",
    "kit_path: kit",
    "level: observe",
    "paths: {records: tenet}",
    "owners: [{id: owner, name: Owner, roles: [owner]}]",
    "stop: {failing_evaluations: 3}",
    "checks: {lint: {run: node lint.mjs, report: sarif, report_from: file, report_path: .tenet/reports/lint.sarif}}",
    "",
  ].join("\n"));
  await repo.write("tenet/packets/CP-1234-test/packet.yaml", [
    "id: CP-1234", 'title: "Test work"', "type: feature", "lane: quick", "stage: build", "status: active", "history:",
    "  - {at: 2026-12-01T00:00Z, to: intake, by: Owner}",
    "  - {at: 2026-12-01T00:01Z, from: intake, to: build, by: Owner}", "",
  ].join("\n"));
  await repo.write("tenet/packets/CP-1234-test/definition.md",
    "---\nallowed_paths: [src/**]\n---\n# Definition\n\nImplements: R-1\n\n- AB-1 A test result is accepted.\n");
  await repo.write("tenet/packets/CP-1234-test/tasks.yaml", "tasks:\n  - {id: T-1, text: Implement it}\n");
  await repo.write("src/feature.ts", "export const feature = 0;\n");
  await repo.write("lint.mjs", lint);
  repo.git(["add", "."]);
  repo.git(["commit", "--quiet", "-m", "fixture"]);
  const assigned = await workAssign("CP-1234", { step: "work" }, { cwd: repo.path, now, actor: "Builder" });
  await repo.write("result.json", JSON.stringify({
    work: "CP-1234", step: "work", attempt: 1, assignment_digest: assigned.result.digest,
    outputs: [`src/feature.ts@sha256:${sha256(await readFile(path.join(repo.path, "src/feature.ts")))}`],
    evidence: [], proposed_events: [{ type: "work.changed", data: { tasks_done: ["T-1"] } }],
  }));
  await workResult("CP-1234", "result.json", { cwd: repo.path, now, actor: "Builder" });
  return repo;
}

async function verify(cwd: string): Promise<string[]> {
  let stdout = "";
  let stderr = "";
  await run(["--json", "--offline", "verify", "--local", "--work", "CP-1234"], {
    cwd, now: () => new Date("2026-12-11T10:02:00Z"),
    stdout: { write: (text) => { stdout += String(text); } },
    stderr: { write: (text) => { stderr += String(text); } },
  });
  const written = (JSON.parse(stdout) as { result?: { written?: string[] } }).result?.written;
  assert.ok(written, stdout + stderr);
  return written;
}

test("tenet verify --local --work hands SARIF hints to the fix loop and keeps what it should", async () => {
  const repo = await fixture();
  const relative = ".tenet/runs/CP-1234/findings.json";
  const read = () => readFile(path.join(repo.path, relative), "utf8");
  const hints = [{ rule_id: "no-any", path: "src/feature.ts", hint: "use a type" }];
  try {
    await repo.write("mode.txt", "hints");
    assert.ok((await verify(repo.path)).includes(relative));
    assert.deepEqual(JSON.parse(await read()).fix_hints, hints);

    // A run whose report is missing learns nothing, so the failure's hints stay.
    await repo.write("mode.txt", "broken");
    await verify(repo.path);
    assert.deepEqual(JSON.parse(await read()).fix_hints, hints);

    // A complete report with no findings means there is nothing left to repair.
    await repo.write("mode.txt", "clean");
    await verify(repo.path);
    assert.deepEqual(JSON.parse(await read()).fix_hints, []);

    // Findings written by a person or another tool are never replaced or emptied.
    const theirs = '{"findings":[{"id":"F-1"}]}\n';
    await repo.write(relative, theirs);
    for (const mode of ["hints", "clean", "broken"]) {
      await repo.write("mode.txt", mode);
      assert.ok(!(await verify(repo.path)).includes(relative), mode);
      assert.equal(await read(), theirs, mode);
    }
  } finally {
    await repo.cleanup();
  }
});

test("an assignment marks Tenet's check hints as untrusted input", async () => {
  const repo = await fixture();
  const loop = path.join(repo.path, "kit/loops/build.yaml");
  // No station loop reads `findings` for a builder yet, so this one is given the input.
  await repo.write("kit/loops/build.yaml",
    (await readFile(loop, "utf8")).replace("inputs: [assignment, context, tests]", "inputs: [assignment, findings]"));
  const trust = async () => (await workAssign("CP-1234", { step: "work" }, { cwd: repo.path, now, actor: "Builder" }))
    .result.assignment.inputs.find((input) => input.name === "findings")?.trust;
  try {
    await writeFixHints(repo.path, "CP-1234", [{ rule_id: "r", path: "src/feature.ts", hint: "report prose" }]);
    assert.equal(await trust(), "untrusted");
    await repo.write(".tenet/runs/CP-1234/findings.json", '{"findings":[]}\n');
    assert.equal(await trust(), "repository");
  } finally {
    await repo.cleanup();
  }
});

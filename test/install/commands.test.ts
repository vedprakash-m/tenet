import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { readFile } from "node:fs/promises";
import { makeDoctorCommand } from "../../dist/commands/doctor.js";
import { makeInitCommand } from "../../dist/commands/init.js";
import { makeRemoveCommand } from "../../dist/commands/remove.js";
import { makeUpgradeCommand } from "../../dist/commands/upgrade.js";
import { packageVersion } from "../helpers/packageVersion.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";

function writer() {
  let text = "";
  return {
    output: { write(value: string | Uint8Array) { text += String(value); } },
    text: () => text,
  };
}

function context(overrides: Record<string, unknown> = {}) {
  const stdout = writer();
  const stderr = writer();
  return {
    args: [],
    options: {},
    cwd: process.cwd(),
    stdin: Readable.from([]),
    stdout: stdout.output,
    stderr: stderr.output,
    now: () => new Date("2026-11-23T10:00:00Z"),
    json: true,
    quiet: false,
    verbose: false,
    offline: false,
    ...overrides,
    captures: { stdout, stderr },
  };
}

const fixtureIntegrity = async () => ({
  customRegistry: false,
  release: { package: "fixture", version: "0.1", integrity: "fixture" },
});

const plan = {
  created: ["tenet.yaml"],
  blocks: [{ path: "AGENTS.md", kind: "markdown" as const }],
  keys: [],
  local_keys: [],
  hosts: [{ id: "agents", capability: "skills+mcp" as const }],
  ci_mode: "none" as const,
  ci_reason: "local only",
};

test("init command prompts, collects answers and returns the exact install result", async () => {
  const value = {
    plan,
    wrote: { created: ["tenet.yaml"], blocks: [], keys: [], local_keys: [] },
    findings: [],
  };
  const acceptedPlan = {
    ...plan,
    created: [".github/workflows/ci.yml", "tenet.yaml"],
    ci_mode: "existing-ci" as const,
    ci_reason: "existing CI reporter edit accepted",
  };
  let preflightCalls = 0;
  const preflight = async (options: Record<string, unknown>) => ({
    plan: options.answers ? acceptedPlan : plan,
    findings: [],
    diagnostics: [],
    prompts: [
      { key: "purpose" as const, question: "What is this project for?" },
      {
        key: "kind" as const,
        question: "Project kind (service/library/data/infrastructure/ml/other) [other]:",
        options: ["other" as const],
        default: "other",
      },
      ...(!options.answers ? [{
        key: "reporterEdit" as const,
        question: "Add a test reporter setting to the existing CI job?",
        default: false,
      }] : []),
    ],
    facts: {
      repository: { cwd: ".", git: true, head: null, branch: "main", remote: null, forge: "other" as const, empty: true },
      runner: null,
      ci: { jobs: [], selected: null },
      owners: [],
      purpose: null,
      kind: null,
    },
  });
  const preflightWithCount = async (options: Record<string, unknown>) => {
    preflightCalls += 1;
    return preflight(options);
  };
  let received: Record<string, unknown> | undefined;
  const command = makeInitCommand({
    integrity: fixtureIntegrity,
    terminal: true,
    preflight: preflightWithCount as never,
    init: async (options) => {
      received = options;
      return value;
    },
  });
  const request = context({ stdin: Readable.from(["y\n", "An example\n", "\n", "y\n"]) });
  const outcome = await command.run?.(request) as { result: unknown; findings: unknown[] };
  assert.deepEqual(outcome, { result: value, findings: [] });
  assert.deepEqual(received?.answers, {
    purpose: "An example",
    kind: "other",
    continue: true,
    allowReporterEdit: true,
  });
  assert.equal(preflightCalls, 2);
  assert.match(request.captures.stdout.text(),
    /Add a test reporter[\s\S]*Will edit:\s+- \.github\/workflows\/ci\.yml — adds the Tenet step to the existing test workflow\s+- tenet\.yaml — project policy and checks/);
  assert.match(request.captures.stdout.text(), /Continue\? \[Y\/n\]/);
});

test("[AC-C3] [R2-05] init without a terminal names init and its recovery step", async () => {
  const command = makeInitCommand({ terminal: false });
  const outcome = await command.run?.(context()) as {
    findings: Array<{ code: string; message: string; fix: string }>;
  };
  assert.deepEqual(outcome.findings[0], {
    code: "TN-INIT-NO-TTY",
    severity: "error",
    rule: null,
    file: null,
    line: null,
    message: "`tenet init` needs an interactive terminal to confirm its plan.",
    fix: "Run it in a terminal, or pass `--yes` to accept the plan.",
  });
});

test("init preflight text lists local host keys exactly", async () => {
  const command = makeInitCommand({
    integrity: fixtureIntegrity,
    terminal: false,
    preflight: async () => ({
      plan: {
        ...plan,
        local_keys: [{
          host: "vscode",
          path: "C:/Users/fixture/AppData/Roaming/Code/User/mcp.json",
          pointer: "/servers/tenet",
        }],
      },
      findings: [],
      diagnostics: [],
      prompts: [],
      facts: {
        repository: { cwd: ".", git: true, head: "abc", branch: "main", remote: "https://github.com/x/y", forge: "github" as const, empty: false },
        runner: null,
        ci: { jobs: [], selected: null },
        owners: [],
        purpose: null,
        kind: null,
      },
    }),
    init: async () => ({
      plan,
      wrote: { created: [], blocks: [], keys: [], local_keys: [] },
      findings: [],
    }),
  });
  const request = context({ options: { "--yes": true } });
  await command.run?.(request);
  assert.match(request.captures.stdout.text(),
    /Will edit locally \(outside repository\):\s+- vscode: C:\/Users\/fixture\/AppData\/Roaming\/Code\/User\/mcp\.json\/servers\/tenet — registers the Tenet MCP server locally for vscode/);
});

test("[AC-C4] [R2-06] [AB-D10] [F-09] init plan decides create or edit and gives every path a purpose", async (t) => {
  const repo = await tmpRepo("init-create-edit");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\n");
  await repo.write("AGENTS.md", "# Existing\n");
  const setupPlan = {
    ...plan,
    created: ["tenet.yaml", ".github/workflows/tenet.yml"],
    blocks: [{ path: "AGENTS.md", kind: "markdown" as const }],
  };
  const command = makeInitCommand({
    integrity: fixtureIntegrity,
    terminal: true,
    preflight: async () => ({
      plan: setupPlan,
      findings: [],
      diagnostics: [],
      prompts: [],
      facts: {
        repository: { cwd: repo.path, git: true, head: "abc", branch: "main", remote: null, forge: "github" as const, empty: false },
        runner: null,
        ci: { jobs: [], selected: null },
        owners: [],
        purpose: null,
        kind: null,
      },
    }),
    init: async () => ({
      plan: setupPlan,
      wrote: { created: [], blocks: [], keys: [], local_keys: [] },
      findings: [],
    }),
  });
  const request = context({ cwd: repo.path, options: { "--yes": true }, json: false });
  await command.run?.(request);
  const text = request.captures.stdout.text();
  assert.match(text, /Will create:\s+- \.github\/workflows\/tenet\.yml — records Tenet proof from the default branch/);
  assert.match(text, /Will edit:\s+- tenet\.yaml — project policy and checks\s+- AGENTS\.md — Tenet workflow and review rules for agents/);
});

test("init command asks before authorizing local host edits", async () => {
  let received: Record<string, unknown> | undefined;
  const candidate = {
    host: "claude",
    path: "C:/Users/fixture/.claude.json",
    pointer: "/mcpServers/tenet",
  };
  const preflight = async (options: Record<string, unknown>) => ({
    plan: {
      ...plan,
      local_keys: (options.answers as { allowLocalHosts?: boolean } | undefined)?.allowLocalHosts
        ? [candidate]
        : [],
    },
    findings: [],
    diagnostics: [],
    prompts: [{
      key: "localHosts" as const,
      question: "Edit local host settings outside the repository?",
      default: false,
      local_keys: [candidate],
    }],
    facts: {
      repository: { cwd: ".", git: true, head: "abc", branch: "main", remote: null, forge: "none" as const, empty: false },
      runner: null,
      ci: { jobs: [], selected: null },
      owners: [],
      purpose: "fixture",
      kind: "service",
    },
  });
  const command = makeInitCommand({
    integrity: fixtureIntegrity,
    terminal: true,
    preflight: preflight as never,
    init: async (options) => {
      received = options;
      return {
        plan: { ...plan, local_keys: [] },
        wrote: { created: [], blocks: [], keys: [], local_keys: [] },
        findings: [],
      };
    },
  });
  const request = context({ stdin: Readable.from(["n\n", "\n"]) });
  await command.run?.(request);
  assert.ok(received);
  assert.equal((received.answers as { allowLocalHosts?: boolean }).allowLocalHosts, false);
  assert.equal((received?.localHosts as boolean), false);
  assert.match(request.captures.stdout.text(), /Edit local host settings outside the repository\? \[y\/N\]/);
  assert.match(request.captures.stdout.text(), /No local host settings changed/);
});

test("[AB-B4] [F-12] init explains every Claude Code host write in its plan", async () => {
  const command = makeInitCommand({
    integrity: fixtureIntegrity,
    terminal: false,
    preflight: async () => ({
      plan: {
        ...plan,
        created: [
          ".claude/skills/tenet-draft-specs/SKILL.md",
          ...plan.created,
        ],
        blocks: [
          { path: "CLAUDE.md", kind: "markdown" as const },
          ...plan.blocks,
        ],
        keys: [{ path: ".mcp.json", pointer: "/mcpServers/tenet" }],
        hosts: [
          { id: "agents", capability: "skills+mcp" as const },
          { id: "claude", capability: "skills+mcp" as const },
        ],
      },
      findings: [],
      diagnostics: [],
      prompts: [],
      facts: {
        repository: { cwd: ".", git: true, head: "abc", branch: "main", remote: null, forge: "none" as const, empty: false },
        runner: null,
        ci: { jobs: [], selected: null },
        owners: [],
        purpose: "fixture",
        kind: "service",
      },
    }),
    init: async () => ({
      plan,
      wrote: { created: [], blocks: [], keys: [], local_keys: [] },
      findings: [],
    }),
  });
  const request = context({ options: { "--yes": true } });
  await command.run?.(request);
  const output = request.captures.stdout.text();
  assert.match(output, /\.claude\/skills\/tenet-draft-specs\/SKILL\.md — Claude Code skill/);
  assert.match(output, /CLAUDE\.md — points Claude Code to AGENTS\.md/);
  assert.match(output, /\.mcp\.json\/mcpServers\/tenet — registers the Tenet MCP server/);
});

test("[AB-B4] [F-21] init passes repeated --host selections and explains a host-neutral plan", async () => {
  let preflightHosts: unknown;
  let initHosts: unknown;
  const command = makeInitCommand({
    integrity: fixtureIntegrity,
    terminal: false,
    preflight: async (options) => {
      preflightHosts = options.hosts;
      return {
        plan,
        findings: [],
        diagnostics: [],
        prompts: [],
        facts: {
          repository: { cwd: ".", git: true, head: "abc", branch: "main", remote: null, forge: "none" as const, empty: false },
          runner: null,
          ci: { jobs: [], selected: null },
          owners: [],
          purpose: "fixture",
          kind: "service",
        },
      };
    },
    init: async (options) => {
      initHosts = options.hosts;
      return {
        plan,
        wrote: { created: [], blocks: [], keys: [], local_keys: [] },
        findings: [],
      };
    },
  });
  const request = context({ options: {
    "--yes": true,
    "--host": ["claude", "vscode"],
  } });
  await command.run?.(request);
  assert.deepEqual(preflightHosts, ["claude", "vscode"]);
  assert.deepEqual(initHosts, ["claude", "vscode"]);
  assert.match(
    request.captures.stdout.text(),
    /No agent host found; skills are in \.agents\/skills\/\. Rerun with `--host claude` to set up Claude Code\./,
  );
  assert.match(request.captures.stdout.text(), /`tenet build --target claude-code` then adds its agents, skills and protected-file hook\./);

  const invalid = await command.run?.(context({
    options: { "--yes": true, "--host": "unknown" },
  })) as { findings: Array<{ code: string }> };
  assert.equal(invalid.findings[0]?.code, "TN-USAGE-INIT");
});

test("init command turns policy failures into canonical findings", async () => {
  const command = makeInitCommand({
    integrity: fixtureIntegrity,
    preflight: async () => ({
      plan: null,
      findings: [],
      diagnostics: [{
        code: "TN-ENV-NOT-GIT",
        severity: "error",
        rule: null,
        file: null,
        line: null,
        message: "Directory fixture is not a Git repository.",
        fix: "Run `git init`.",
      }],
      prompts: [],
      facts: {
        repository: { cwd: ".", git: false, head: null, branch: null, remote: null, forge: "none" as const, empty: false },
        runner: null,
        ci: { jobs: [], selected: null },
        owners: [],
        purpose: null,
        kind: null,
      },
    }),
  });
  const outcome = await command.run?.(context({ options: { "--yes": true } })) as {
    findings: Array<{ code: string }>;
  };
  assert.equal(outcome.findings[0]?.code, "TN-ENV-NOT-GIT");
});

test("upgrade, remove and doctor wrappers preserve their public results", async () => {
  const upgradeValue = {
    from: packageVersion,
    to: "0.1.0-alpha.1",
    changed: [{ path: "tenet.lock", action: "replaced" as const }],
  };
  const removeValue = {
    removed: [{ path: "tenet.lock", kind: "file" as const }],
    kept: [{ path: "tenet", reason: "spec-or-records" as const }],
    reminder: "Remove the branch rule.",
  };
  const checks = [
    { name: "node" as const, ok: true, detail: "Node.js 22.15.0" },
  ];
  const upgrade = await makeUpgradeCommand({ upgrade: async () => upgradeValue })
    .run?.(context()) as { result: unknown };
  const remove = await makeRemoveCommand({ remove: async () => removeValue, preview: async () => removeValue })
    .run?.(context({ options: { "--yes": true } })) as { result: unknown };
  const doctor = await makeDoctorCommand({
    doctor: async () => ({ checks, findings: [], exitCode: 0 }),
  }).run?.(context()) as { result: unknown; exitCode: number };
  assert.deepEqual(upgrade.result, upgradeValue);
  assert.deepEqual(remove.result, removeValue);
  assert.deepEqual(doctor, { result: { checks }, findings: [], exitCode: 0 });
});

test("[AC-C2] [R2-21] remove human output lists deleted files and kept interview answers", async () => {
  const command = makeRemoveCommand({
    remove: async () => ({
      removed: [
        { path: ".tenet/onboard/inventory.json", kind: "file" },
        { path: ".tenet/cache/session/output.txt", kind: "file" },
      ],
      kept: [{
        path: ".tenet/onboard/interview.json",
        reason: "owner-answers",
      }],
      reminder: null,
    }),
  });
  const request = context({ json: false, options: { "--yes": true } });
  const output = await command.run?.(request);
  assert.deepEqual(output, { result: null, findings: [] });
  assert.match(request.captures.stdout.text(),
    /Removed: \.tenet\/onboard\/inventory\.json \(file\)/);
  assert.match(request.captures.stdout.text(),
    /Removed: \.tenet\/cache\/session\/output\.txt \(file\)/);
  assert.match(request.captures.stdout.text(),
    /Kept: \.tenet\/onboard\/interview\.json — Owner interview answers/);
});

test("install result schemas accept the exact public shapes", async () => {
  const ajv = new Ajv2020({ strict: true });
  const examples = {
    init: {
      plan,
      wrote: { created: ["tenet.yaml"], blocks: [], keys: [], local_keys: [] },
      findings: [],
    },
    upgrade: { from: "1.0.0", to: "1.0.1", changed: [] },
    remove: {
      removed: [],
      kept: [{
        path: ".tenet/onboard/interview.json",
        reason: "owner-answers",
      }],
      reminder: null,
    },
    doctor: { checks: [{ name: "node", ok: true, detail: "Node.js 22.15.0" }] },
  };
  for (const [name, example] of Object.entries(examples)) {
    const schema = JSON.parse(await readFile(`kit/schemas/results/${name}.json`, "utf8"));
    assert.equal(ajv.compile(schema)(example), true, name);
  }
});

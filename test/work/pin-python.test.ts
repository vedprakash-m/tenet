import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { buildVerify } from "../verify/build.ts";

buildVerify();
const { runBaseline } = await import("../../dist/work/baseline.js");
const python = process.platform === "win32" ? "python" : "python3";
const executable = (root: string) => path.join(root, process.platform === "win32" ? "Scripts" : "bin",
  process.platform === "win32" ? "python.exe" : "python");
const pyproject = "[project]\nname = 'greet'\nversion = '1.0'\n";
const command = "python -m pytest --junitxml=.tenet/reports/test.xml";
const policy = { specs: { id_prefix: "R" }, checks: { test: { run: command, report: "junit", report_from: "file" } } };
const testFile = "tests/test_greet.py";

function invoke(program: string, args: string[], cwd?: string): string {
  const result = spawnSync(program, args, { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

async function environment(repo: Awaited<ReturnType<typeof tmpRepo>>, pytest = true, root = path.join(repo.path, ".venv")): Promise<string> {
  invoke(python, ["-m", "venv", "--without-pip", root]);
  const site = process.platform === "win32" ? path.join(root, "Lib", "site-packages") :
    invoke(executable(root), ["-c", "import sysconfig; print(sysconfig.get_path('purelib'))"]);
  // An offline stand-in, so that these cases do not depend on what the machine has installed.
  if (pytest) await cp(new URL("../fixtures/python-baseline/pytest.py", import.meta.url), path.join(site, "pytest.py"));
  return site;
}

async function fixture(t: { after(cleanup: () => Promise<void>): void }, options: {
  source?: string; venv?: boolean; pytest?: boolean; editable?: boolean; requirements?: boolean; mixed?: boolean;
  linked?: boolean; command?: string; unsafe?: boolean; installed?: Record<string, string>; manifest?: string;
} = {}) {
  const repo = await tmpRepo("python-baseline");
  t.after(repo.cleanup);
  await repo.write("pyproject.toml", options.manifest ?? pyproject);
  await repo.write(".gitignore", ".venv/\n.tenet/\n__pycache__/\n");
  if (options.mixed) await repo.write("package.json", '{"name":"mixed","private":true}\n');
  if (options.requirements) await repo.write("requirements/dev.txt", "pytest\n");
  const source = options.source ?? "greet.py";
  await repo.write(source, "def greeting():\n    return 'old'\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const commit = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write(source, "def greeting():\n    return 'new'\n");
  if (options.requirements) await repo.write("requirements/dev.txt", "pytest\nanother-package==2\n");
  let site = "";
  if (options.venv ?? true) {
    site = await environment(repo, options.pytest ?? true);
    if (options.editable) {
      const target = path.dirname(path.join(repo.path, source));
      await writeFile(path.join(site, "editable.pth"), "import __editable___greet_finder; __editable___greet_finder.install()\n");
      await writeFile(path.join(site, "__editable___greet_finder.py"),
        `import sys\n\ndef install():\n    sys.path.insert(0, ${JSON.stringify(target)})\n`);
      await writeFile(path.join(site, "plain.pth"), target + "\n");
    }
    if (options.unsafe) await symlink(path.join(repo.path, "src"), path.join(site, "external_dep"), "junction");
  }
  for (const [name, text] of Object.entries(options.installed ?? {})) {
    const filename = path.join(site, name);
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, text);
  }
  let cwd = repo.path;
  if (options.linked) {
    cwd = path.join(repo.path, ".tenet", "linked");
    repo.git(["worktree", "add", "--quiet", "--detach", cwd]);
  }
  const baseline = (body = "from greet import greeting\n    assert greeting() == 'new'") => {
    const source = `def test_tenet_AB_1():\n    ${body}\n`;
    return writeFile(path.join(cwd, testFile), source).then(() => runBaseline({ cwd, commit, tests: [testFile],
      cases: ["AB-1"], policy: options.command ? { ...policy, checks: { test: { ...policy.checks.test, run: options.command } } } as never : policy as never }));
  };
  await mkdir(path.join(cwd, "tests"), { recursive: true });
  return { repo, baseline };
}

test("[AB-1] flat Python fails on base even when editable hooks point at the change", async (t) => {
  const { baseline } = await fixture(t, { venv: true, editable: true });
  assert.deepEqual(await baseline(), { failed: true, failure_id: "AB-1" });
});

test("[AB-1] src layout is imported from the baseline, not the editable checkout", async (t) => {
  const { baseline } = await fixture(t, { source: "src/greet.py", venv: true, editable: true });
  assert.deepEqual(await baseline(), { failed: true, failure_id: "AB-1" });
});

test("[AB-1] nested Python dependency edits are inconclusive", async (t) => {
  const { baseline } = await fixture(t, { requirements: true });
  const result = await baseline();
  assert.equal(result.failed, false);
  assert.match(result.failed ? "" : result.reason, /requirements\/dev\.txt.*other dependencies/);
});

test("[AB-1] missing third-party Python package is inconclusive, not a failing case", async (t) => {
  const { baseline } = await fixture(t);
  const result = await baseline("import missing_external_dependency");
  assert.equal(result.failed, false);
  assert.match(result.failed ? "" : result.reason, /missing_external_dependency|dependencies may be missing/);
});

test("[AB-1] a Python project with Node metadata still runs Python checks", async (t) => {
  const { baseline } = await fixture(t, { mixed: true });
  assert.deepEqual(await baseline(), { failed: true, failure_id: "AB-1" });
});

test("[AB-1] no pytest in the selected environment is inconclusive", async (t) => {
  const { baseline } = await fixture(t, { pytest: false });
  const result = await baseline();
  assert.equal(result.failed, false);
  assert.match(result.failed ? "" : result.reason, /pytest.*not installed|pytest.*unavailable/);
});

test("[AB-1] a linked worktree can use the main checkout venv", async (t) => {
  const { baseline } = await fixture(t, { venv: true, linked: true });
  assert.deepEqual(await baseline(), { failed: true, failure_id: "AB-1" });
});

test("[AB-1] a site-package link back to checkout is inconclusive unless baseline source wins", async (t) => {
  const { repo, baseline } = await fixture(t, { venv: true, unsafe: true });
  await repo.write("src/dep.py", "value = 1\n");
  const result = await baseline();
  assert.equal(result.failed, false);
  assert.match(result.failed ? "" : result.reason, /external_dep.*links back/);
});

test("[AB-1] an unavailable explicit Python interpreter is inconclusive", async (t) => {
  const { baseline } = await fixture(t, { venv: false, command: "missing-python/python -m pytest --junitxml=.tenet/reports/test.xml" });
  const result = await baseline();
  assert.equal(result.failed, false);
  assert.match(result.failed ? "" : result.reason, /interpreter is unavailable/);
});

test("[AB-1] unsupported ecosystems are refused by name", async (t) => {
  for (const [file, expected] of [["go.mod", /Go/], ["Cargo.toml", /Rust/], ["pom.xml", /Java/],
    ["environment.yml", /conda/], ["poetry.lock", /poetry/]] as const) {
    const { repo, baseline } = await fixture(t);
    await repo.write(file, "");
    const result = await baseline();
    assert.equal(result.failed, false, file);
    assert.match(result.failed ? "" : result.reason, expected, file);
  }
});

test("[AB-1] poetry-only pyproject is refused by name", async (t) => {
  const { baseline } = await fixture(t, { manifest: "[tool.poetry]\nname = 'greet'\nversion = '1.0'\n" });
  const result = await baseline();
  assert.equal(result.failed, false);
  assert.match(result.failed ? "" : result.reason, /poetry/);
});

test("[AB-1] Python bytecode cannot reuse stale checkout caches", async (t) => {
  const { repo, baseline } = await fixture(t);
  const marker = path.join(repo.path, ".tenet", "python-cache");
  await mkdir(path.dirname(marker), { recursive: true });
  const result = await baseline(`import sys\n    with open(${JSON.stringify(marker)}, 'w') as marker: marker.write(str(sys.pycache_prefix) + '|' + str(sys.dont_write_bytecode))\n    from greet import greeting\n    assert greeting() == 'new'`);
  assert.deepEqual(result, { failed: true, failure_id: "AB-1" });
  const value = await readFile(marker, "utf8");
  assert.match(value, /pycache\|True$/);
});

test("[AB-1] a direct pytest command uses the same safe Python bootstrap", async (t) => {
  const { baseline } = await fixture(t, { command: "pytest --junitxml=.tenet/reports/test.xml" });
  assert.deepEqual(await baseline(), { failed: true, failure_id: "AB-1" });
});

for (const uv of ["uv run --no-sync python -m pytest", "uv run pytest"]) {
  test(`[AB-1] ${uv} is read as pytest in the project's .venv, without starting uv`, async (t) => {
    const { baseline } = await fixture(t, { venv: true, editable: true, command: `${uv} --junitxml=.tenet/reports/test.xml` });
    const PATH = process.env.PATH;
    // Only Python and Git stay reachable, so a started uv would fail the check.
    const tools = (PATH ?? "").split(path.delimiter).filter((entry) => !/uv/i.test(entry)).join(path.delimiter);
    process.env.PATH = tools;
    t.after(() => { process.env.PATH = PATH; });
    assert.deepEqual(await baseline(), { failed: true, failure_id: "AB-1" });
  });
}

test("[AB-1] a uv check without the project's .venv is inconclusive", async (t) => {
  const { baseline } = await fixture(t, { venv: false, command: "uv run --no-sync python -m pytest --junitxml=.tenet/reports/test.xml" });
  const result = await baseline();
  assert.match(result.failed ? "" : result.reason, /\.venv is missing; run `uv sync`/);
});

test("[AB-1] uv options that choose other packages are refused, not guessed", async (t) => {
  const { baseline } = await fixture(t, { venv: true, command: "uv run --with other python -m pytest --junitxml=.tenet/reports/test.xml" });
  const result = await baseline();
  assert.match(result.failed ? "" : result.reason, /not a supported Python pytest command/);
});

test("[AB-1] one check's environment does not stand in for another's", async (t) => {
  const { repo } = await fixture(t, { venv: true });
  await writeFile(path.join(repo.path, testFile), "def test_tenet_AB_1():\n    from greet import greeting\n    assert greeting() == 'new'\n");
  const second = { ...policy.checks.test, run: "missing-python/python -m pytest --junitxml=.tenet/reports/second.xml",
    report_path: ".tenet/reports/second.xml" };
  const result = await runBaseline({ cwd: repo.path, commit: repo.git(["rev-parse", "HEAD"]).trim(), tests: [testFile],
    cases: ["AB-1"], policy: { ...policy, checks: { ...policy.checks, second } } as never });
  assert.match(result.failed ? "" : result.reason, /check second: .*interpreter is unavailable/);
});

test("[AB-1] an active environment outside the project is used when the project has none", async (t) => {
  const { repo, baseline } = await fixture(t, { venv: false });
  const elsewhere = await tmpRepo("python-active");
  t.after(elsewhere.cleanup);
  const root = path.join(elsewhere.path, "shared environment");
  await environment(repo, true, root);
  const before = process.env.VIRTUAL_ENV;
  process.env.VIRTUAL_ENV = root;
  t.after(() => { if (before === undefined) delete process.env.VIRTUAL_ENV; else process.env.VIRTUAL_ENV = before; });
  assert.deepEqual(await baseline(), { failed: true, failure_id: "AB-1" });
});

// Each test passes on the base code and fails only when the changed copy runs, so a "failed" answer is a false proof.
const changed = "def greeting():\n    return 'new'\n";
const record = (name: string) => ({
  [`${name}-1.0.dist-info/METADATA`]: `Metadata-Version: 2.1\nName: ${name}\nVersion: 1.0\n`,
  [`${name}-1.0.dist-info/RECORD`]: "greet/__init__.py,,\ngreet/extra.py,,\n",
});

test("[AB-1] an installed copy of a project outside root and src cannot stand in for the base", async (t) => {
  for (const installed of [
    { "greet/__init__.py": changed },
    { "greet/__init__.py": changed, ...record("greet") },
  ]) {
    const { baseline } = await fixture(t, { source: "lib/greet/__init__.py", installed });
    const result = await baseline("from greet import greeting\n    assert greeting() == 'old'");
    assert.match(result.failed ? "false proof" : result.reason, /greet only from an installed copy/);
  }
});

test("[AB-1] an installed copy is refused also when the test swallows the import error", async (t) => {
  const { baseline } = await fixture(t, { source: "lib/greet/__init__.py", installed: { "greet/__init__.py": changed } });
  const result = await baseline("try:\n        import greet\n    except ImportError:\n        greet = None\n    assert greet");
  assert.match(result.failed ? "false proof" : result.reason, /greet only from an installed copy/);
});

test("[AB-1] a source folder the test puts on the path wins over the installed copy", async (t) => {
  const { baseline } = await fixture(t, { source: "lib/greet/__init__.py", installed: { "greet/__init__.py": changed } });
  assert.deepEqual(await baseline("import sys; sys.path.insert(0, 'lib')\n    from greet import greeting\n    assert greeting() == 'new'"),
    { failed: true, failure_id: "AB-1" });
});

test("[AB-1] a namespace package is not completed from an installed copy", async (t) => {
  const { repo, baseline } = await fixture(t, { source: "src/greet/old.py",
    installed: { "greet/old.py": changed, "greet/extra.py": changed } });
  assert.match(JSON.stringify(await baseline("from greet.old import greeting\n    assert greeting() == 'old'")), /failed tagged|did not|passed|reported/i);
  // The base has no such module, and the change adds it: that is a real failure on the base.
  await repo.write("src/greet/extra.py", changed);
  assert.deepEqual(await baseline("from greet.extra import greeting\n    assert greeting() == 'new'"), { failed: true, failure_id: "AB-1" });
});

test("[AB-1] another package in a shared namespace is used, and a missing one proves nothing", async (t) => {
  const { baseline } = await fixture(t, { source: "src/google/greet/__init__.py", installed: {
    "google/other/__init__.py": "X = 1\n", "google/greet/__init__.py": changed, "google/copied.py": "X = 1\n",
    "other-1.0.dist-info/METADATA": "Metadata-Version: 2.1\nName: other\nVersion: 1.0\n",
    "other-1.0.dist-info/RECORD": "google/other/__init__.py,,\nother-1.0.dist-info/METADATA,,\n" } });
  assert.deepEqual(await baseline("from google import other\n    from google.greet import greeting\n    assert (other.X, greeting()) == (1, 'new')"),
    { failed: true, failure_id: "AB-1" });
  const passed = await baseline("from google import other\n    from google.greet import greeting\n    assert (other.X, greeting()) == (1, 'old')");
  assert.equal(passed.failed, false);
  const missing = await baseline("from google import absent\n    assert absent.X == 1");
  assert.match(missing.failed ? "false proof" : missing.reason, /google could not be imported/);
  const copied = await baseline("from google import copied\n    assert copied.X == 2");
  assert.match(copied.failed ? "false proof" : copied.reason, /google\.copied only from an installed copy/);
});

test("[AB-1] an installed compiled module with a project name proves nothing", async (t) => {
  const suffix = process.platform === "win32" ? "pyd" : "abi3.so";
  for (const source of ["lib/fast/__init__.py", "src/other/__init__.py"]) {
    const { repo, baseline } = await fixture(t, { source, installed: { [`fast.${suffix}`]: "not a library" } });
    if (source.startsWith("src/")) await repo.write("rust/fast.rs", "");
    const result = await baseline("import fast\n    assert fast");
    assert.match(result.failed ? "false proof" : result.reason, /fast only from an installed copy/);
  }
  const { baseline } = await fixture(t, { installed: { [`binary.${suffix}`]: "not a library" } });
  const result = await baseline("import binary\n    assert binary");
  assert.match(result.failed ? "false proof" : result.reason, /an import failed for a reason/);
});

test("[AB-1] a generated module that only the installed copy has proves nothing", async (t) => {
  const { baseline } = await fixture(t, { source: "src/greet/__init__.py", installed: { "greet/__init__.py": changed, "greet/built.py": changed } });
  const result = await baseline("from greet import built\n    assert built.greeting() == 'new'");
  assert.match(result.failed ? "false proof" : result.reason, /greet\.built could not be imported/);
});

test("[AB-1] an import error in a line of source is not taken for an error", async (t) => {
  const { baseline } = await fixture(t);
  assert.deepEqual(await baseline("try:\n        import json\n    except ImportError:\n        json = None\n    assert not json"),
    { failed: true, failure_id: "AB-1" });
});

test("[AB-1] an installed module the project has no source for proves nothing", async (t) => {
  const { baseline } = await fixture(t, { source: "src/greet/__init__.py", installed: { "greet/built.py": changed } });
  const result = await baseline("from greet.built import greeting\n    assert greeting() == 'new'");
  assert.match(result.failed ? "false proof" : result.reason, /greet\.built could not be imported/);
});

test("[AB-1] a missing package that only shares a folder name proves nothing", async (t) => {
  const { repo, baseline } = await fixture(t);
  await repo.write("app/README.md", "notes\n");
  const result = await baseline("import app\n    app.run()");
  assert.match(result.failed ? "false proof" : result.reason, /app could not be imported/);
});

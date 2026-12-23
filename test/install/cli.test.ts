import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanupTestRoot, tmpRepo } from "../helpers/tmpRepo.ts";
import { fakeTty } from "../helpers/fakeTty.ts";
import { run as runCli } from "../../dist/cli.js";
import { init } from "../../dist/install/init.js";
import { remove } from "../../dist/install/remove.js";

import { packageVersion } from "../helpers/packageVersion.ts";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));

test.after(async () => {
  await cleanupTestRoot();
});

function run(repo: string, ...args: string[]) {
  let child = spawnSync(process.execPath, [cli, "--json", "--cwd", repo, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    env: {
      ...process.env,
      TENET_INSTALL_INTEGRITY: `sha512-${"A".repeat(86)}==`,
    },
  });
  for (let attempt = 0; attempt < 3 && /SyntaxError:.*export named/.test(child.stderr); attempt += 1) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    child = spawnSync(process.execPath, [cli, "--json", "--cwd", repo, ...args], {
      cwd: process.cwd(),
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        TENET_INSTALL_INTEGRITY: `sha512-${"A".repeat(86)}==`,
      },
    });
  }
  const envelope = JSON.parse(child.stdout) as {
    ok: boolean;
    command: string;
    result: unknown;
    errors: Array<{ code: string; file: string | null; message: string; fix: string }>;
  };
  return { child, envelope };
}

function runWithoutIntegrity(repo: string, ...args: string[]) {
  const env = { ...process.env, TENET_TEST_REGISTRY_INTEGRITY: "not-found" };
  delete env.TENET_INSTALL_INTEGRITY;
  const child = spawnSync(process.execPath, [cli, "--json", "--cwd", repo, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    env,
  });
  return { child, envelope: JSON.parse(child.stdout) as {
    ok: boolean;
    command: string;
    result: unknown;
    errors: Array<{ code: string; message: string }>;
  } };
}

function runWithIntegrity(repo: string, integrity: string, ...args: string[]) {
  const child = spawnSync(process.execPath, [cli, "--json", "--cwd", repo, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    env: { ...process.env, TENET_INSTALL_INTEGRITY: integrity },
  });
  return { child, envelope: JSON.parse(child.stdout) as {
    ok: boolean;
    errors: Array<{ code: string; message: string }>;
  } };
}

function humanInit(repo: string, offline = false): string {
  const env = { ...process.env };
  if (offline) {
    delete env.TENET_INSTALL_INTEGRITY;
    env.TENET_TEST_REGISTRY_INTEGRITY = "not-found";
  } else {
    env.TENET_INSTALL_INTEGRITY = `sha512-${"A".repeat(86)}==`;
  }
  const child = spawnSync(process.execPath, [cli, "--cwd", repo, "init", "--yes", ...(offline ? ["--offline"] : [])], {
    cwd: process.cwd(), encoding: "utf8", shell: false, windowsHide: true,
    env,
  });
  assert.equal(child.status, 0, child.stderr);
  return child.stdout;
}

function runWithRegistryError(repo: string, error: string, ...args: string[]) {
  const env = {
    ...process.env,
    TENET_TEST_REGISTRY_ERROR: error,
  };
  delete env.TENET_INSTALL_INTEGRITY;
  const child = spawnSync(process.execPath, [cli, "--json", "--cwd", repo, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    env,
  });
  return {
    child,
    envelope: JSON.parse(child.stdout) as {
      ok: boolean;
      errors: Array<{ code: string; message: string }>;
    },
  };
}

async function packageIntegrity(): Promise<string> {
  const files = new Set(["package.json", "LICENSE", "README.md"]);
  async function visit(relative: string): Promise<void> {
    const entries = await readdir(path.resolve(relative), { withFileTypes: true }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    });
    for (const entry of entries ?? []) {
      const item = `${relative}/${entry.name}`;
      if (entry.isDirectory()) await visit(item);
      else if (entry.isFile()) files.add(item);
    }
  }
  for (const directory of ["dist", "kit", "pkg/migrations", "pkg/conformance", "pkg/hosts"]) {
    await visit(directory);
  }
  const hash = createHash("sha512");
  for (const relative of [...files].sort()) {
    hash.update(relative);
    hash.update("\0");
    hash.update(await readFile(path.resolve(relative)));
  }
  return `sha512-${hash.digest("base64")}`;
}

async function tree(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function visit(relative = ""): Promise<void> {
    const directory = path.join(root, ...relative.split("/").filter(Boolean));
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const item = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(item);
      else result[item] = (await readFile(path.join(root, ...item.split("/")))).toString("base64");
    }
  }
  await visit();
  return result;
}

test("dist CLI runs init, repeat init, doctor, upgrade and remove", async (t) => {
  const repo = await tmpRepo("install-cli");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
  await repo.write("README.md", "# CLI fixture\n");
  repo.git(["add", "README.md"]);
  repo.git(["commit", "-qm", "fixture"]);

  const first = run(repo.path, "init", "--yes");
  assert.equal(first.child.status, 0, first.child.stdout);
  assert.match(first.child.stderr, /Will create:/);
  const human = humanInit(repo.path);
  assert.match(human, /Next: tenet onboard drafts your specifications/);
  assert.doesNotMatch(human, /Next: commit your setup files/);
  assert.match(first.child.stderr, /tenet\.yaml/);
  assert.equal(first.envelope.command, "init");
  assert.equal(first.envelope.ok, true);
  assert.deepEqual(Object.keys(first.envelope.result as object), [
    "plan", "wrote", "findings",
  ]);

  const second = run(repo.path, "init", "--yes");
  assert.equal(second.child.status, 0, second.child.stdout);
  assert.deepEqual((second.envelope.result as {
    wrote: { created: string[]; blocks: unknown[]; keys: unknown[]; local_keys: unknown[] };
  }).wrote, { created: [], blocks: [], keys: [], local_keys: [] });

  const doctor = run(repo.path, "doctor");
  assert.equal(doctor.child.status, 0, doctor.child.stdout);
  assert.equal(doctor.child.stderr, "");
  assert.deepEqual(Object.keys(doctor.envelope.result as object), ["checks"]);

  const upgrade = run(repo.path, "upgrade");
  assert.equal(upgrade.child.status, 0, upgrade.child.stdout);
  const manifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal((upgrade.envelope.result as { from: string }).from, manifest.version);

  const remove = run(repo.path, "remove", "--yes");
  assert.equal(remove.child.status, 0, remove.child.stdout);
  assert.equal((remove.envelope.result as { reminder: string | null }).reminder !== null, true);
  await assert.rejects(readFile(path.join(repo.path, "tenet.lock")));
  assert.equal(await readFile(path.join(repo.path, "README.md"), "utf8"), "# CLI fixture\n");
});

test("check after existing-repository init does not misreport onboarding files as malformed", async (t) => {
  const repo = await tmpRepo("install-check-before-onboard");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
  await repo.write("README.md", "# Existing repository\n");
  repo.git(["add", "README.md"]);
  repo.git(["commit", "-qm", "fixture"]);

  assert.equal(run(repo.path, "init", "--yes", "--offline").child.status, 0);
  const checked = run(repo.path, "check");
  assert.equal(checked.child.status, 1);
  assert.equal(checked.envelope.ok, false);
  assert.deepEqual(checked.envelope.errors.map((finding) => finding.code), ["TN-ONBOARD-REQUIRED"]);
  assert.match(checked.envelope.errors[0]?.fix ?? "", /tenet onboard/i);
  await repo.write("tenet/vision.md", "# Vision\n");
  const partial = run(repo.path, "check");
  assert.equal(partial.child.status, 1);
  assert.ok(partial.envelope.errors.some((finding) => finding.code === "TN-SCHEMA"));
});

test("[AC-C1] [R2-19] one-file onboarding keeps a same-version upgrade unchanged", async (t) => {
  const repo = await tmpRepo("install-upgrade-onboard-layout");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
  await repo.write("README.md", "# Layout fixture\n");
  repo.git(["add", "README.md"]);
  repo.git(["commit", "-qm", "fixture"]);

  assert.equal(run(repo.path, "init", "--yes").child.status, 0);
  const onboarded = run(repo.path, "onboard", "--inventory-only");
  assert.equal(onboarded.child.status, 0, onboarded.child.stderr);
  const assignment = (onboarded.envelope.result as {
    assignment: { layout: string };
  }).assignment;
  assert.equal(assignment.layout, "one-file");
  await repo.write("tenet/intent.md", "# Synthetic one-file intent\n");
  const before = await tree(repo.path);

  const upgraded = run(repo.path, "upgrade");
  assert.equal(upgraded.child.status, 0, upgraded.child.stderr);
  assert.deepEqual(upgraded.envelope.result, {
    from: packageVersion,
    to: packageVersion,
    changed: [],
  });
  assert.deepEqual(await tree(repo.path), before);
});

test("[AC-D1] [CP-0070] same-version upgrade preserves prior manifest attributes and drops deleted paths", async (t) => {
  const repo = await tmpRepo("install-upgrade-prior-manifest-paths");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);

  assert.equal(run(repo.path, "init", "--yes", "--offline").child.status, 0);
  const manifest = JSON.parse(await readFile(path.join(repo.path, ".tenet/manifest.json"), "utf8")) as {
    created: Array<{ path: string }>;
  };
  assert.ok(manifest.created.some(({ path: itemPath }) => itemPath === "tenet/intent.md"));
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "install"]);
  assert.equal(run(repo.path, "onboard", "--inventory-only").child.status, 0);
  const before = await readFile(path.join(repo.path, ".gitattributes"), "utf8");
  assert.match(before, /^tenet\/intent\.md text eol=lf$/m);

  const upgrade = run(repo.path, "upgrade", "--offline");
  assert.equal(upgrade.child.status, 0, upgrade.child.stderr);
  assert.deepEqual(upgrade.envelope.result, {
    from: packageVersion,
    to: packageVersion,
    changed: [],
  });
  assert.equal(await readFile(path.join(repo.path, ".gitattributes"), "utf8"), before);

  await rm(path.join(repo.path, "tenet/intent.md"));
  const afterDelete = run(repo.path, "upgrade", "--offline");
  assert.equal(afterDelete.child.status, 0, afterDelete.child.stderr);
  await assert.rejects(readFile(path.join(repo.path, "tenet/intent.md")), { code: "ENOENT" });
  assert.doesNotMatch(
    await readFile(path.join(repo.path, ".gitattributes"), "utf8"),
    /^tenet\/intent\.md text eol=lf$/m,
  );
});

test("[AC-D2] [CP-0070] remove JSON lists the install manifest it deletes", async (t) => {
  const repo = await tmpRepo("install-remove-json-manifest");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
  await repo.write("README.md", "# Remove fixture\n");
  repo.git(["add", "README.md"]);
  repo.git(["commit", "-qm", "fixture"]);

  assert.equal(run(repo.path, "init", "--yes", "--offline").child.status, 0);
  const removed = run(repo.path, "remove", "--yes");
  assert.equal(removed.child.status, 0, removed.child.stderr);
  const result = removed.envelope.result as {
    removed: Array<{ path: string; kind: string }>;
  };
  assert.ok(result.removed.some(({ path: itemPath, kind }) =>
    itemPath === ".tenet/manifest.json" && kind === "file"));
  await assert.rejects(readFile(path.join(repo.path, ".tenet/manifest.json")), { code: "ENOENT" });
});

async function snapshotInstallTree(root: string) {
  return Object.fromEntries(await Promise.all(
    (await readdir(root, { recursive: true, withFileTypes: true }))
      .filter((item) => item.isFile() && !path.relative(root, item.parentPath).split(path.sep).includes(".git"))
      .map(async (item) => {
        const filename = path.join(item.parentPath, item.name);
        return [path.relative(root, filename), await readFile(filename)];
      }),
  ));
}

for (const [command, ...flags] of [["upgrade", "--offline"], ["remove", "--yes"]] as const) {
  test(`dist CLI ${command} preserves the repository when the pending manifest is damaged`, async (t) => {
    const repo = await tmpRepo(`install-${command}-damaged-pending`);
    t.after(repo.cleanup);
    repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
    await repo.write("README.md", "# User file\n");
    repo.git(["add", "README.md"]);
    repo.git(["commit", "-qm", "fixture"]);
    const installed = run(repo.path, "init", "--yes", "--offline");
    assert.equal(installed.child.status, 0, installed.child.stdout);

    const pending = ".tenet/manifest.pending.json";
    for (const damaged of ['{"partial":true}', "{", ""]) {
      await repo.write(pending, damaged);
      const before = await snapshotInstallTree(repo.path);
      const refused = run(repo.path, command, ...flags);
      assert.deepEqual(await snapshotInstallTree(repo.path), before);
      const [finding] = refused.envelope.errors;
      assert.equal(finding?.code, "TN-INIT-EXISTS");
      assert.equal(refused.child.status, 4, refused.child.stdout);
      assert.equal(finding?.file, pending);
      assert.match(finding.message, /pending install manifest.*damaged/i);
      assert.match(finding.fix, /back up.*restore.*retry/i);
    }
  });
}

for (const [command, ...flags] of [["upgrade", "--offline"], ["remove", "--yes"]] as const) {
  for (const [kind, manifestPath, damaged] of [
    ["active", ".tenet/manifest.json", '{"partial":true}'],
    ["local", ".tenet/manifest.local.json", '{"schema_version":1,"profile_roots":{},"keys":[null]}'],
  ] as const) {
    test(`dist CLI ${command} refuses the damaged ${kind} install manifest without changes`, async (t) => {
      const repo = await tmpRepo(`install-${command}-damaged-${kind}`);
      t.after(repo.cleanup);
      repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
      await repo.write("README.md", "# User file\n");
      repo.git(["add", "README.md"]);
      repo.git(["commit", "-qm", "fixture"]);
      const installed = run(repo.path, "init", "--yes", "--offline");
      assert.equal(installed.child.status, 0, installed.child.stdout);
      await repo.write(manifestPath, damaged);
      const before = await snapshotInstallTree(repo.path);

      const refused = run(repo.path, command, ...flags);

      assert.deepEqual(await snapshotInstallTree(repo.path), before);
      const [finding] = refused.envelope.errors;
      assert.equal(finding?.code, "TN-INIT-EXISTS", refused.child.stdout);
      assert.equal(refused.child.status, 4, refused.child.stdout);
      assert.equal(finding.file, manifestPath);
      assert.match(finding.message, /install manifest.*damaged/i);
      assert.match(finding.fix, /back up.*restore.*retry/i);
    });
  }
}

test("[AB-4] init refuses every damaged active manifest without writes, even with force", async (t) => {
  for (const [kind, damaged] of [
    ["truncated", '{"schema_version":1,'],
    ["empty", ""],
    ["wrong-shape", '{"schema_version":1,"version":"0.4.1","created":[],"blocks":[],"keys":null}'],
  ] as const) {
    for (const force of [false, true]) {
      const repo = await tmpRepo(`install-init-damaged-active-${kind}-${force}`);
      t.after(repo.cleanup);
      await repo.write("README.md", "# User file\n");
      repo.git(["add", "README.md"]);
      repo.git(["commit", "-qm", "fixture"]);
      assert.equal(run(repo.path, "init", "--yes", "--offline").child.status, 0);
      await repo.write(".tenet/manifest.json", damaged);
      const before = await snapshotInstallTree(repo.path);
      const flags = ["--yes", "--offline", ...(force ? ["--force"] : [])];
      const refused = run(repo.path, "init", ...flags);
      assert.deepEqual(await snapshotInstallTree(repo.path), before, `${kind} force=${force}`);
      const [finding] = refused.envelope.errors;
      assert.equal(finding?.code, "TN-INIT-EXISTS", `${kind} force=${force}: ${refused.child.stdout}`);
      assert.equal(refused.child.status, 4, refused.child.stdout);
      assert.equal(finding.file, ".tenet/manifest.json");
      assert.match(finding.message, /install manifest.*damaged/i);
      assert.match(finding.fix, /back up.*restore.*retry/i);
    }
  }
});

test("dist CLI reports canonical command usage failures", async (t) => {
  const repo = await tmpRepo("install-cli-usage");
  t.after(repo.cleanup);
  for (const command of ["init", "upgrade", "remove", "doctor"]) {
    const output = run(repo.path, command, "unexpected");
    assert.equal(output.child.status, 2, output.child.stdout);
    assert.equal(output.envelope.errors[0]?.code, `TN-USAGE-${command.toUpperCase()}`);
  }
});

test("unpublished local versions use exact local integrity and warn", async (t) => {
  const repo = await tmpRepo("install-no-registry-integrity");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/local-integrity.git"]);
  await repo.write("README.md", "# Local build\n");
  repo.git(["add", "README.md"]);
  repo.git(["commit", "-qm", "fixture"]);
  const output = runWithoutIntegrity(repo.path, "init", "--yes");
  assert.equal(output.child.status, 0, output.child.stderr);
  assert.equal(output.envelope.ok, true);
  assert.match(output.child.stderr, /not on the registry.*local package integrity/i);
  const lock = JSON.parse(await readFile(path.join(repo.path, "tenet.lock"), "utf8")) as {
    integrity: string;
    "x-integrity-source": string;
  };
  assert.equal(lock["x-integrity-source"], "local");
  assert.equal(lock.integrity, await packageIntegrity());
  assert.ok((output.envelope.result as { findings: Array<{ kind: string }> }).findings
    .some(({ kind }) => kind === "local-integrity"));
  const doctor = runWithoutIntegrity(repo.path, "doctor");
  assert.equal(doctor.child.status, 0, doctor.child.stderr);
  assert.match(doctor.child.stderr, /local package integrity.*CI workflows cannot verify/i);
  const upgraded = runWithoutIntegrity(repo.path, "upgrade");
  assert.equal(upgraded.child.status, 0, upgraded.child.stderr);
  assert.match(upgraded.child.stderr, /not on the registry.*local package integrity/i);
});

test("[AB-D3] [F-10] offline empty-repo init keeps local integrity and other findings", async (t) => {
  const repo = await tmpRepo("install-empty-intent");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);

  const installed = runWithoutIntegrity(repo.path, "init", "--yes", "--offline");
  assert.equal(installed.child.status, 0, installed.child.stderr);
  const human = humanInit(repo.path, true);
  assert.match(human, /Next: commit your setup files, then run tenet onboard/);
  assert.doesNotMatch(human, /Next: tenet onboard drafts/);
  const findings = (installed.envelope.result as { findings: Array<{ kind: string }> }).findings;
  assert.ok(findings.some(({ kind }) => kind === "local-integrity"));
  assert.ok(findings.some(({ kind }) => kind === "no-test-report"));
  assert.ok(!findings.some((finding) => JSON.stringify(finding).includes("not on the registry")));
  const intent = await readFile(path.join(repo.path, "tenet", "intent.md"), "utf8");
  assert.match(intent, /^## Vision$/m);
  assert.match(intent, /^\| ID \| Purpose or boundary \| Serves \/ Target \| Origin \|$/m);
  assert.doesNotMatch(intent, /^\| V-\d+ /m);
  assert.match(
    intent,
    /<!-- Add your vision here, or run tenet onboard\. -->\n\n\| ID \|/,
  );
  const starter = await readFile(path.resolve("examples/starter/tenet/intent.md"), "utf8");
  const templateExamples = [
    "Checkout recovers cleanly from transient gateway timeouts for returning shoppers.",
    "≤1% checkout timeout failure",
    "A payment request that times out is retried at most once, never twice.",
    "Card numbers and verification codes are never written to logs or error messages.",
    "src/checkout/gateway.ts",
    "src/checkout/retry.ts",
    "Checkout shows a single waiting indicator during a retry",
    "First slice: implement single-retry timeout handling",
  ];
  for (const [name, seed] of [["generated seed", intent], ["starter", starter]] as const) {
    for (const example of templateExamples) {
      assert.equal(seed.includes(example), false, `${name} retained template example: ${example}`);
    }
    assert.match(seed, /^## Vision$/m);
    assert.match(seed, /^\| ID \| Purpose or boundary \| Serves \/ Target \| Origin \|$/m);
    assert.match(seed, /<!-- Add your vision here, or run tenet onboard\. -->\n\n\| ID \|/);
    assert.doesNotMatch(
      seed,
      /\|---\|---\|---\|---\|\n<!-- Add your vision here, or run tenet onboard\. -->/,
    );
    assert.doesNotMatch(seed, /^\| V-\d+ /m);
    assert.doesNotMatch(seed, /^\| V-\d+ .*\| asked \|$/m);
    assert.doesNotMatch(seed, /\{origin:\s*asked(?:;|\})/);
  }
  assert.doesNotMatch(intent, /^- R-\d+\b/m);

  const checked = runWithoutIntegrity(repo.path, "check");
  assert.equal(checked.child.status, 0, checked.child.stderr);
  assert.equal(checked.envelope.ok, true);
  assert.deepEqual(checked.envelope.errors, []);

  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "install"]);
  const onboard = run(repo.path, "onboard", "--inventory-only");
  assert.equal(onboard.child.status, 0, onboard.child.stderr);
  const result = onboard.envelope.result as {
    findings: Array<{ kind: string }>;
  };
  assert.deepEqual(result.findings.filter((finding) => finding.kind === "dead-path"), []);
});

test("interactive purpose seed keeps the Vision row in the table", async (t) => {
  const repo = await tmpRepo("install-interactive-intent");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  const io = fakeTty("Recover checked-out work safely.\n\n\n\n");
  const priorRegistry = process.env.TENET_TEST_REGISTRY_INTEGRITY;
  process.env.TENET_TEST_REGISTRY_INTEGRITY = "not-found";
  try {
    const exit = await runCli(
      ["--offline", "init"],
      { cwd: repo.path, ...io, checkEnvironment: false },
    );
    assert.equal(exit, 0, io.stderr.text);
  } finally {
    if (priorRegistry === undefined) delete process.env.TENET_TEST_REGISTRY_INTEGRITY;
    else process.env.TENET_TEST_REGISTRY_INTEGRITY = priorRegistry;
  }

  const intent = await readFile(path.join(repo.path, "tenet", "intent.md"), "utf8");
  assert.match(
    intent,
    /\|---\|---\|---\|---\|\n\| V-1 \| Recover checked-out work safely\. \| Undecided \| asked \|/,
  );
  assert.doesNotMatch(
    intent,
    /\|---\|---\|---\|---\|\n<!-- Add your vision here, or run tenet onboard\. -->\n\| V-1 /,
  );

  const checked = run(repo.path, "check");
  assert.equal(checked.child.status, 0, checked.child.stderr);
  assert.equal(checked.envelope.ok, true);
  assert.deepEqual(checked.envelope.errors, []);

  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "install"]);
  const inventory = run(repo.path, "onboard", "--inventory-only");
  assert.equal(inventory.child.status, 0, inventory.child.stderr || inventory.child.stdout);
  const onboard = run(repo.path, "onboard", "--card");
  assert.equal(onboard.child.status, 0, onboard.child.stderr || onboard.child.stdout);
  assert.match(
    (onboard.envelope.result as { card: string }).card,
    /Vision · 1 statement · 1 asked · 1 min/,
  );
});

test("malformed integrity overrides return TN-LOCK-INVALID", async (t) => {
  const repo = await tmpRepo("install-invalid-integrity");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "fixture"]);
  const output = runWithIntegrity(repo.path, "not-an-sri", "init", "--yes");
  assert.equal(output.child.status, 1, output.child.stdout);
  assert.equal(output.envelope.ok, false);
  assert.equal(output.envelope.errors[0]?.code, "TN-LOCK-INVALID");
  assert.doesNotMatch(output.envelope.errors[0]?.message ?? "", /TN-INTERNAL/);
});

test("registry transport failure writes nothing during init", async (t) => {
  const repo = await tmpRepo("install-registry-transport-failure");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "fixture"]);
  const before = await tree(repo.path);

  const output = runWithRegistryError(
    repo.path,
    "ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE",
    "init",
    "--yes",
  );

  assert.equal(output.child.status, 3, output.child.stdout);
  assert.equal(output.envelope.ok, false);
  assert.equal(output.envelope.errors[0]?.code, "TN-ENV-REGISTRY");
  assert.equal(
    output.envelope.errors[0]?.message,
    `Could not reach the npm registry to verify @vedprakash-m/tenet@${packageVersion}: ` +
      "the TLS or proxy handshake failed.",
  );
  assert.deepEqual(await tree(repo.path), before);
});

test("[AB-D3] [F-10] offline init replaces only local integrity and keeps first findings", async (t) => {
  const repo = await tmpRepo("install-offline-registry-transport-failure");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "fixture"]);

  const output = runWithRegistryError(
    repo.path,
    "ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE",
    "init",
    "--yes",
    "--offline",
  );

  assert.equal(output.child.status, 0, output.child.stderr);
  assert.equal(output.envelope.ok, true);
  const findings = (output.envelope.result as { findings: Array<{ kind: string }> }).findings;
  assert.ok(findings.some(({ kind }) => kind === "local-integrity"));
  assert.ok(findings.some(({ kind }) => kind === "no-test-report"));
  assert.ok(!findings.some((finding) => JSON.stringify(finding).includes("not on the registry")));
  const lock = JSON.parse(await readFile(path.join(repo.path, "tenet.lock"), "utf8")) as {
    integrity: string;
    "x-integrity-source": string;
  };
  assert.equal(lock["x-integrity-source"], "local");
  assert.equal(lock.integrity, await packageIntegrity());
});

test("[AB-E1] [F-56] same-version upgrade ignores registry failure and writes nothing", async (t) => {
  const repo = await tmpRepo("upgrade-registry-transport-failure");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "fixture"]);
  const installed = runWithoutIntegrity(repo.path, "init", "--yes");
  assert.equal(installed.child.status, 0, installed.child.stderr);
  const before = await tree(repo.path);

  const output = runWithRegistryError(
    repo.path,
    "ETIMEDOUT",
    "upgrade",
  );

  assert.equal(output.child.status, 0, output.child.stderr);
  assert.equal(output.envelope.ok, true);
  assert.deepEqual(output.envelope.errors, []);
  assert.deepEqual(output.envelope.result, {
    from: packageVersion,
    to: packageVersion,
    changed: [],
  });
  assert.deepEqual(await tree(repo.path), before);
});

test("init onboard remove restores the repository including generated directories", async (t) => {
  const repo = await tmpRepo("install-onboard-remove-tree");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
  await repo.write("README.md", "# Lifecycle fixture\n");
  repo.git(["add", "README.md"]);
  repo.git(["commit", "-qm", "fixture"]);
  const before = await tree(repo.path);

  const installed = run(repo.path, "init", "--yes");
  assert.equal(installed.child.status, 0, installed.child.stderr);
  const onboarded = run(repo.path, "onboard", "--inventory-only");
  assert.equal(onboarded.child.status, 0, onboarded.child.stderr);
  const removed = run(repo.path, "remove", "--yes");
  assert.equal(removed.child.status, 0, removed.child.stderr);

  assert.deepEqual(await tree(repo.path), before);
  await assert.rejects(lstat(path.join(repo.path, ".tenet")), { code: "ENOENT" });
});

test("real node-service fixture initializes, is idempotent and removes exactly", async (t) => {
  const repo = await tmpRepo("install-real-node-service");
  t.after(repo.cleanup);
  const home = path.join(path.dirname(repo.path), `home-${path.basename(repo.path)}`);
  await mkdir(home, { recursive: true });
  const homeBefore = await tree(home);
  t.after(() => rm(home, { recursive: true, force: true }));
  const fixture = path.resolve("pkg/evals/onboarding/node-service/repo");
  for (const entry of await readdir(fixture, { withFileTypes: true })) {
    await cp(path.join(fixture, entry.name), path.join(repo.path, entry.name), {
      recursive: true,
      force: true,
    });
  }
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "fixture"]);
  const original = await tree(repo.path);
  const env = {
    ...process.env,
    TENET_TEST_REGISTRY_INTEGRITY: "not-found",
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
  };
  delete env.TENET_INSTALL_INTEGRITY;
  const invoke = (...args: string[]) => {
    const child = spawnSync(process.execPath, [cli, "--json", "--cwd", repo.path, ...args], {
      cwd: process.cwd(),
      encoding: "utf8",
      env,
      shell: false,
      windowsHide: true,
    });
    return { child, envelope: JSON.parse(child.stdout) as {
      ok: boolean;
      command: string;
      result: Record<string, unknown>;
      errors: unknown[];
    } };
  };

  const first = invoke("init", "--yes");
  assert.equal(first.child.status, 0, first.child.stderr);
  assert.equal(first.envelope.ok, true);
  assert.ok(Array.isArray((first.envelope.result.plan as { created: unknown[] }).created));
  assert.ok(((first.envelope.result.wrote as { created: unknown[] }).created).length > 0);
  assert.doesNotMatch(
    await readFile(path.join(repo.path, "tenet.yaml"), "utf8"),
    /\bdocuments:/,
  );

  const second = invoke("init", "--yes");
  assert.equal(second.child.status, 0, second.child.stderr);
  assert.deepEqual((second.envelope.result.wrote as {
    created: unknown[];
    blocks: unknown[];
    keys: unknown[];
    local_keys: unknown[];
  }), { created: [], blocks: [], keys: [], local_keys: [] });

  const removed = invoke("remove", "--yes");
  assert.equal(removed.child.status, 0, removed.child.stderr);
  assert.deepEqual(await tree(repo.path), original);
  assert.deepEqual(await tree(home), homeBefore);
});

test("local-host consent writes only Windows cmd shims and removes them", async () => {
  for (const platform of ["win32", "linux", "darwin"] as const) {
    const repo = await tmpRepo(`install-local-host-${platform}`);
    const home = path.join(path.dirname(repo.path), `home-${path.basename(repo.path)}`);
    try {
      await mkdir(home, { recursive: true });
      await repo.write("CLAUDE.md", "# Fixture\n");
      repo.git(["add", "CLAUDE.md"]);
      repo.git(["commit", "-qm", "fixture"]);
      const options = {
        cwd: repo.path,
        yes: true,
        localHosts: true,
        environment: {
          platform,
          localProfileRoot: home,
          registry: {
            package: "@vedprakash-m/tenet",
            releases: {
              [packageVersion]: { integrity: `sha512-${"A".repeat(86)}==` },
              "0.0.0": { integrity: `sha512-${"A".repeat(86)}==` },
            },
          },
          ...(platform === "win32" ? { windowsCommandShimRequired: ["claude"] } : {}),
        },
      };
      const first = await init(options);
      if (platform === "win32") {
        assert.equal(first.wrote.local_keys.length, 1);
        await readFile(path.join(home, ".claude.json"), "utf8");
      } else {
        assert.deepEqual(first.wrote.local_keys, []);
        await assert.rejects(readFile(path.join(home, ".claude.json")), { code: "ENOENT" });
      }
      await remove(options);
      assert.deepEqual(await tree(home), {});
    } finally {
      await repo.cleanup();
      await rm(home, { recursive: true, force: true });
    }
  }
});

test("init keeps CRLF user lines outside its block, omits CRLF files from eol=lf, and covers tenet/packets/** for safecrlf", async (t) => {
  const repo = await tmpRepo("install-crlf-safecrlf");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["config", "core.autocrlf", "true"]);
  repo.git(["config", "core.safecrlf", "true"]);
  const originalGitignore = "node_modules/\r\n*.log\r\n";
  await repo.write(".gitignore", originalGitignore);
  await repo.write("README.md", "# CRLF fixture\r\n");
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "fixture"]);
  const baseBranch = repo.git(["branch", "--show-current"]).trim();

  const initialized = run(repo.path, "init", "--yes", "--offline");
  assert.equal(initialized.child.status, 0, initialized.child.stderr);

  const gitignore = await readFile(path.join(repo.path, ".gitignore"), "utf8");
  assert.ok(gitignore.startsWith(originalGitignore));
  assert.match(gitignore, /^\.tenet\/\*\r$/m);

  const gitattributes = await readFile(path.join(repo.path, ".gitattributes"), "utf8");
  assert.equal(gitattributes.includes("\r"), false);
  assert.doesNotMatch(gitattributes, /^\.gitignore text eol=lf$/m);
  assert.match(gitattributes, /^tenet\/packets\/\*\* text eol=lf$/m);

  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "set up tenet"]);

  const created = run(
    repo.path,
    "new",
    "--title",
    "Add packet",
    "--type",
    "feature",
    "--work-type",
    "feature",
    "--lane",
    "careful",
    "--base",
    baseBranch,
  );
  assert.equal(created.child.status, 0, created.child.stderr);

  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "add packet"]);

  const verified = run(repo.path, "--offline", "verify", "--local");
  assert.equal(verified.child.status, 0, verified.child.stderr);
  assert.equal(verified.envelope.ok, true);
});

test("running init twice over a CRLF .gitignore then remove restores the original bytes", async (t) => {
  const repo = await tmpRepo("install-crlf-reinit-remove");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["config", "core.autocrlf", "true"]);
  repo.git(["config", "core.safecrlf", "true"]);
  const original = "node_modules/\r\n*.log\r\n";
  await repo.write(".gitignore", original);
  await repo.write("README.md", "# CRLF re-init\r\n");
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "fixture"]);

  const first = run(repo.path, "init", "--yes", "--offline");
  assert.equal(first.child.status, 0, first.child.stderr);
  const afterFirst = await readFile(path.join(repo.path, ".gitignore"), "utf8");
  assert.ok(afterFirst.startsWith(original));

  // Simulate an earlier Windows install that appended an LF Tenet block onto CRLF user lines.
  const mixed = afterFirst.replace(/(# tenet:begin [\s\S]*# tenet:end)\r?\n$/, (_, block: string) =>
    `${block.replaceAll("\r\n", "\n")}\n`);
  await repo.write(".gitignore", mixed);

  const second = run(repo.path, "init", "--yes", "--offline");
  assert.equal(second.child.status, 0, second.child.stderr);
  const afterSecond = await readFile(path.join(repo.path, ".gitignore"), "utf8");
  assert.ok(afterSecond.startsWith(original));
  assert.equal(afterSecond.replaceAll("\r\n", "").includes("\n"), false);
  repo.git(["add", "-A"]);

  const removed = run(repo.path, "remove", "--yes");
  assert.equal(removed.child.status, 0, removed.child.stderr);
  const afterRemove = await readFile(path.join(repo.path, ".gitignore"), "utf8");
  assert.equal(afterRemove, original);
  assert.doesNotMatch(afterRemove, /tenet:begin/);
});

test("upgrade heals mixed CRLF/LF .gitignore from prior installs, updates created block hashes, and removes cleanly", async (t) => {
  const repo = await tmpRepo("install-upgrade-crlf-mixed");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["config", "core.autocrlf", "true"]);
  repo.git(["config", "core.safecrlf", "true"]);
  const original = "node_modules/\r\n*.log\r\n";
  await repo.write(".gitignore", original);
  await repo.write("README.md", "# Upgrade CRLF\r\n");
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "fixture"]);

  const initialized = run(repo.path, "init", "--yes", "--offline");
  assert.equal(initialized.child.status, 0, initialized.child.stderr);

  // Simulate an older Windows install: LF Tenet block inside a CRLF .gitignore and stale .gitattributes hash.
  const currentIgnore = await readFile(path.join(repo.path, ".gitignore"), "utf8");
  const legacyIgnore = currentIgnore.replace(
    /(# tenet:begin [\s\S]*# tenet:end)\r?\n$/,
    (_, block: string) => `${block.replaceAll("\r\n", "\n")}\n`,
  );
  await repo.write(".gitignore", legacyIgnore);
  const currentAttrs = await readFile(path.join(repo.path, ".gitattributes"), "utf8");
  await repo.write(".gitattributes", currentAttrs.replace(/^tenet\/packets\/\*\* text eol=lf\n/m, ""));

  const upgraded = run(repo.path, "upgrade", "--offline");
  assert.equal(upgraded.child.status, 0, upgraded.child.stderr);

  const afterUpgrade = await readFile(path.join(repo.path, ".gitignore"), "utf8");
  assert.ok(afterUpgrade.startsWith(original));
  assert.equal(afterUpgrade.replaceAll("\r\n", "").includes("\n"), false);
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "upgraded"]);

  const removed = run(repo.path, "remove", "--yes");
  assert.equal(removed.child.status, 0, removed.child.stderr);
  const result = removed.envelope.result as { kept: unknown[] };
  assert.deepEqual(result.kept, []);
  await assert.rejects(readFile(path.join(repo.path, ".gitattributes")), { code: "ENOENT" });
  const afterRemove = await readFile(path.join(repo.path, ".gitignore"), "utf8");
  assert.equal(afterRemove, original);
});

test("upgrade and re-init preserve user-added lines in Tenet-created block files across remove", async (t) => {
  const repo = await tmpRepo("install-created-block-user-lines");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  await repo.write("README.md", "# Created block user lines\n");
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "fixture"]);

  const initialized = run(repo.path, "init", "--yes", "--offline");
  assert.equal(initialized.child.status, 0, initialized.child.stderr);

  const initialAttrs = await readFile(path.join(repo.path, ".gitattributes"), "utf8");
  const staleWithUserLine = `${initialAttrs.replace(/^tenet\/packets\/\*\* text eol=lf\n/m, "")}*.png binary\n`;
  await repo.write(".gitattributes", staleWithUserLine);
  repo.git(["add", ".gitattributes"]);
  repo.git(["commit", "-qm", "user edit and stale block"]);

  const upgraded = run(repo.path, "upgrade", "--offline");
  assert.equal(upgraded.child.status, 0, upgraded.child.stderr);
  const afterUpgrade = await readFile(path.join(repo.path, ".gitattributes"), "utf8");
  assert.match(afterUpgrade, /^tenet\/packets\/\*\* text eol=lf$/m);
  assert.match(afterUpgrade, /^\*\.png binary$/m);

  const removedAfterUpgrade = run(repo.path, "remove", "--yes");
  assert.equal(removedAfterUpgrade.child.status, 0, removedAfterUpgrade.child.stderr);
  const afterRemove = await readFile(path.join(repo.path, ".gitattributes"), "utf8");
  assert.equal(afterRemove, "*.png binary\n");
  assert.doesNotMatch(afterRemove, /tenet:begin/);

  // Re-init over a created file that already has user-added lines must also keep them on remove.
  const reinitRepo = await tmpRepo("install-reinit-created-block-user-lines");
  t.after(reinitRepo.cleanup);
  reinitRepo.git(["config", "user.name", "Fixture Owner"]);
  reinitRepo.git(["config", "user.email", "fixture@example.invalid"]);
  await reinitRepo.write("README.md", "# Reinit created block user lines\n");
  reinitRepo.git(["add", "-A"]);
  reinitRepo.git(["commit", "-qm", "fixture"]);

  assert.equal(run(reinitRepo.path, "init", "--yes", "--offline").child.status, 0);
  const attrs = await readFile(path.join(reinitRepo.path, ".gitattributes"), "utf8");
  await reinitRepo.write(".gitattributes", `${attrs}*.png binary\n`);
  assert.equal(run(reinitRepo.path, "init", "--yes", "--offline").child.status, 0);
  assert.equal(run(reinitRepo.path, "remove", "--yes").child.status, 0);
  assert.equal(await readFile(path.join(reinitRepo.path, ".gitattributes"), "utf8"), "*.png binary\n");
});

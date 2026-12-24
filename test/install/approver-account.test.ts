import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { parse } from "yaml";
import { makeInitCommand } from "../../dist/commands/init.js";
import { packageVersion } from "../helpers/packageVersion.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const question = /Which GitHub account may answer approval requests\?/g;
const reminder = /No GitHub account can answer approval requests yet/;

async function init(t: { after: (cleanup: () => Promise<void>) => void }, answers: string[], options: {
  yes?: boolean; remote?: string; policy?: string;
} = {}) {
  const repo = await tmpRepo("approver-account");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", options.remote ?? "https://github.com/fixture/approver.git"]);
  await repo.write("package.json", JSON.stringify({ name: "approver", scripts: { test: "node --test" } }));
  await repo.write("package-lock.json", JSON.stringify({ name: "approver", lockfileVersion: 3, packages: {} }));
  if (options.policy) await repo.write("tenet.yaml", options.policy);
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "fixture"]);
  let output = "";
  const sink = { write(value: string | Uint8Array) { output += String(value); return true; } };
  const command = makeInitCommand({
    terminal: true,
    integrity: async () => ({
      customRegistry: false,
      release: { package: "@vedprakash-m/tenet", version: packageVersion, integrity: `sha512-${"A".repeat(86)}==` },
    }) as never,
  });
  const result = await command.run?.({
    args: [], options: options.yes ? { "--yes": true } : {}, cwd: repo.path,
    stdin: Readable.from([answers.map((answer) => `${answer}\n`).join("")]), stdout: sink, stderr: sink,
    now: () => new Date("2026-12-23T10:00:00Z"), json: false, quiet: false, verbose: false, offline: false,
  } as never);
  const filename = path.join(repo.path, "tenet.yaml");
  const policy = existsSync(filename) ? parse(await readFile(filename, "utf8")) as { owners?: unknown } : null;
  return { result, output, policy };
}

test("init asks for the approving account and writes it to the Owner's entry", async (t) => {
  const { result, output, policy } = await init(t, ["@Octo-Cat", "y"]);
  assert.deepEqual(result?.findings, [], output);
  assert.equal(output.match(question)?.length, 1);
  assert.deepEqual(policy?.owners, [
    { id: "fixture-owner", name: "Fixture Owner", roles: ["owner"], forge_accounts: ["Octo-Cat"] },
  ]);
  assert.doesNotMatch(output, reminder);
});

test("a blank answer writes no account and says approval requests can't be answered yet", async (t) => {
  const { result, output, policy } = await init(t, ["", "y"]);
  assert.deepEqual(result?.findings, [], output);
  assert.deepEqual(policy?.owners, [{ id: "fixture-owner", name: "Fixture Owner", roles: ["owner"] }]);
  assert.match(output, reminder);
});

test("init --yes never guesses the account and says how to add it", async (t) => {
  const { result, output, policy } = await init(t, [], { yes: true });
  assert.deepEqual(result?.findings, [], output);
  assert.equal(output.match(question), null);
  assert.deepEqual(policy?.owners, [{ id: "fixture-owner", name: "Fixture Owner", roles: ["owner"] }]);
  assert.match(output, reminder);
});

test("an answer that isn't one GitHub account changes nothing", async (t) => {
  for (const answer of ["octo cat", "octo,cat", "@org/team", "-octo", "octo--cat", "a".repeat(40)]) {
    const { result, policy } = await init(t, [answer, "y"]);
    assert.equal(result?.findings?.[0]?.code, "TN-USAGE-INIT", answer);
    assert.equal(policy, null, answer);
  }
});

test("init doesn't ask without GitHub", async (t) => {
  const { output } = await init(t, ["y"], { remote: "https://gitlab.com/fixture/approver.git" });
  assert.equal(output.match(question), null);
  assert.doesNotMatch(output, reminder);
});

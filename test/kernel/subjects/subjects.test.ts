import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tmpRepo } from "../../helpers/tmpRepo.ts";
import { built, eventCases } from "../events/build.ts";

const { subject, subjectForTree } = await import(built("kernel/subjects.js"));
const { deriveAlias } = await import(built("kernel/aliases.js"));

test("[CP-0007] committed subject excludes generated views, project records and .tenet", async () => {
  const repo = await tmpRepo("subject-tree");
  try {
    await repo.write("src/separate file.ts", "const value = 1;\n");
    await repo.write("records/spec.md", "Intent\n");
    repo.git(["add", "."]);
    repo.git(["commit", "--quiet", "-m", "first tree"]);
    const first = await subject("HEAD", { records_dir: "records" }, { cwd: repo.path });
    await repo.write("records/spec.md", "More intent\n");
    await repo.write(".tenet/generated.json", "{}\n");
    await repo.write("now.html", "<p>View</p>\n");
    repo.git(["add", "."]);
    repo.git(["commit", "--quiet", "-m", "change excluded files"]);
    assert.deepEqual(await subject("HEAD", { records_dir: "records" }, { cwd: repo.path }), first);
    await repo.write("src/separate file.ts", "const value = 2;\n");
    await assert.rejects(subject({ kind: "working-tree" }, { records_dir: "records" }, { cwd: repo.path }), {
      code: "TN-SUBJ-DIRTY",
    });
    assert.deepEqual(await subject("HEAD", { records_dir: "records" }, { cwd: repo.path }), first);
    repo.git(["add", "."]);
    repo.git(["commit", "--quiet", "-m", "change included source"]);
    assert.notDeepEqual(await subject("HEAD", { records_dir: "records" }, { cwd: repo.path }), first);
  } finally {
    await repo.cleanup();
  }
});

test("[CP-0007] raw tree subject preserves non-UTF-8 bytes and byte-order boundaries", () => {
  const records = [
    { mode: "100644", type: "blob", oid: "a".repeat(40), path: Buffer.from([0x61, 0xff]) },
    { mode: "120000", type: "blob", oid: "b".repeat(40), path: Buffer.from("a/\"q\"\t\n") },
  ];
  const exclusion = { records_dir: "records" };
  assert.deepEqual(subjectForTree(records, exclusion), subjectForTree([...records].reverse(), exclusion));
  assert.notDeepEqual(subjectForTree(records, exclusion), subjectForTree(records.map((entry) => ({
    ...entry, path: Buffer.from(entry.path.toString("utf8")),
  })), exclusion));
});

const cases = eventCases;
if (cases) {
  const json = (name: string, file: string) => JSON.parse(readFileSync(path.join(cases, name, file), "utf8"));
  function tree(entries: { mode: string; type: string; oid: string; path: string }[]) {
    return entries.map(({ path: name, ...entry }) => ({ ...entry, path: Buffer.from(name) }));
  }

  test("[CP-0007 independent] p01 subject exclusions and byte sort", () => {
    const name = "p01-subject-exclusions-and-byte-sort";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    for (const entries of input.trees) assert.equal(subjectForTree(tree(entries), input.exclusions).digest, expected.digest);
  });

  test("[CP-0007 independent] p09 alias collision and unusual paths", () => {
    const name = "p09-alias-collision-and-unusual-paths";
    const input = json(name, "input.json");
    const expected = json(name, "expected.json");
    assert.equal(deriveAlias(input.ulid, input.existing_aliases), expected.alias);
    assert.equal(deriveAlias(input.ulid, [...input.existing_aliases, expected.alias]), expected.collided_alias);
    assert.equal(subjectForTree(tree(input.tree), { records_dir: "records" }).digest, expected.subject_digest);
  });


  test("[CP-0007 independent] n09 refuses a dirty working-tree subject", async (t) => {
    const name = "n09-dirty-working-tree-and-self-link";
    const { scenarios: [input] } = json(name, "input.json");
    const { scenarios: [expected] } = json(name, "expected.json");
    const repo = await tmpRepo("dirty-subject");
    t.after(repo.cleanup);
    repo.git(["commit", "--allow-empty", "-qm", "base"]);
    if (input.dirty_working_tree) await repo.write("change.ts", "export const change = true;\n");
    await assert.rejects(subject({ kind: "working-tree" }, input.exclusions, { cwd: repo.path }),
      { code: expected.finding_codes[0] });
  });

  test("[CP-0007 independent] p16 complete aliases and multi-step collisions", () => {
    const name = "p16-alias-multi-collision-and-lease-boundary";
    const scenario = json(name, "input.json").scenarios[0];
    const expected = json(name, "expected.json").scenarios[0];
    assert.deepEqual(scenario.checks.map(({ name, existing_aliases }: { name: string; existing_aliases: string[] }) =>
      ({ name, alias: deriveAlias(scenario.ulid, existing_aliases) })), expected.results);
  });
}

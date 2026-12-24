import assert from "node:assert/strict";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { loadPolicyModule } from "./loadPolicyModule.ts";

const api = loadPolicyModule();

async function withRepo(files: Record<string, string>, run: (policy: never, mod: Awaited<typeof api>) => void) {
  const mod = await api;
  const repository = await tmpRepo("areas");
  try {
    for (const [name, text] of Object.entries(files)) await repository.write(name, text);
    run((await mod.loadPolicy({ cwd: repository.path })) as never, mod);
  } finally {
    await repository.cleanup();
  }
}

const declared = `standard: "0.1.0"
level: observe
areas:
  core: {paths: ["src/**"], owners: [ana], decision_rights: [change-policy], wip: 2}
  web: {paths: ["src/web/**"], owners: [bo]}
`;

test("declared areas keep file order and the last match wins", async () => {
  await withRepo({ "tenet.yaml": declared, CODEOWNERS: "* @zed\n" }, (policy, mod) => {
    assert.deepEqual(mod.listAreas(policy).map((area: { name: string }) => area.name), ["core", "web"]);
    assert.deepEqual(mod.listAreas(policy)[0], {
      name: "core", source: "tenet.yaml", paths: ["src/**"], owners: ["ana"],
      decision_rights: ["change-policy"], wip: 2,
    });
    assert.equal(mod.areaOfPath(policy, "src/web/a.ts")?.name, "web");
    assert.equal(mod.areaOfPath(policy, ".\\src\\a.ts")?.name, "core");
    assert.equal(mod.areaOfPath(policy, "docs/a.md"), null);
  });
});

test("without declared areas each CODEOWNERS pattern is an area", async () => {
  const codeowners = "# c\n* @zed\n/docs/ @ana @bo\nsecret/**\n";
  await withRepo({ "tenet.yaml": 'standard: "0.1.0"\n', CODEOWNERS: codeowners }, (policy, mod) => {
    assert.deepEqual(mod.listAreas(policy).map((area: { name: string }) => area.name), ["*", "/docs/", "secret/**"]);
    assert.equal(mod.areaOfPath(policy, "docs/a.md")?.name, "/docs/");
    assert.equal(mod.areaOfPath(policy, "src/a.ts")?.name, "*");
    assert.deepEqual(mod.areaOfPath(policy, "secret/k")?.owners, []);
    const grouped = mod.areasOfPaths(policy, ["docs/a.md", "src/a.ts", "docs/b.md"]);
    assert.deepEqual(grouped.areas.map((entry: { area: { name: string }; paths: string[] }) => [entry.area.name, entry.paths]),
      [["*", ["src/a.ts"]], ["/docs/", ["docs/a.md", "docs/b.md"]]]);
    assert.deepEqual(grouped.unmatched, []);
  });
});

test("a project with neither has no areas", async () => {
  await withRepo({ "tenet.yaml": 'standard: "0.1.0"\n' }, (policy, mod) => {
    assert.deepEqual(mod.listAreas(policy), []);
    assert.equal(mod.areaOfPath(policy, "src/a.ts"), null);
    assert.deepEqual(mod.areasOfPaths(policy, ["src/a.ts"]), { areas: [], unmatched: ["src/a.ts"] });
  });
});

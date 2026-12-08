import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkAgentCards, instantiateCriteriaTemplate, validateAgentAssignment } from "../../dist/commands/agent.js";
import { validate } from "../../dist/core/schema.js";

const names = ["cards", "unknown-skill", "widened-tools", "same-definition", "wrong-role"];
const kit = path.resolve("kit");

test("[R-015] careful-build criteria instantiate from an assignment", async () => {
  const template = JSON.parse(await readFile(path.join(kit, "criteria", "careful-build.json"), "utf8"));
  const assignment = { work: "pr-27", implements: ["R-012", "R-015"] };
  const record = instantiateCriteriaTemplate(template, assignment);
  assert.equal(record.work, assignment.work);
  assert.deepEqual(record.implements, assignment.implements);
  assert.deepEqual(record.acceptance, template.acceptance);
  assert.equal(validate("criteria", record).ok, true);
  assert.equal(template.work, "${assignment.work}");
  assert.deepEqual(template.implements, ["${assignment.implements}"]);
  assert.throws(() => instantiateCriteriaTemplate(template, { ...assignment, work: "invalid work id" }),
    /invalid instantiated criteria/);

  const instance = JSON.parse(await readFile(path.join("tenet", "packets", "CP-0022-reference-agents", "criteria.json"), "utf8"));
  assert.deepEqual(instance, instantiateCriteriaTemplate(template, {
    work: "CP-0022", implements: ["R-012", "R-013", "R-015"],
  }));
});

for (const name of names) {
  test("[R-012] reference agents " + name, async () => {
    const fixture = JSON.parse(await readFile(path.join("test", "agents", name + ".json"), "utf8"));
    if (fixture.kind === "cards") {
      const { cards, findings } = await checkAgentCards(kit);
      assert.deepEqual(findings, []);
      assert.deepEqual(cards.map((card) => card.name), fixture.names);
      assert.ok(cards.every((card) => card.valid && card.activation === "advisory" && /^sha256:[a-f0-9]{64}$/.test(card.digest)));
      return;
    }
    if (fixture.kind === "assignment") {
      assert.deepEqual(validateAgentAssignment(fixture.input), fixture.reasons);
      return;
    }
    const parent = await realpath(tmpdir());
    const root = await mkdtemp(path.join(parent, "tenet-agent-check-"));
    try {
      await cp(kit, root, { recursive: true });
      const file = path.join(root, "agents", fixture.name + ".md");
      const card = await readFile(file, "utf8");
      const pattern = new RegExp("^" + fixture.field + ":.*$", "m");
      assert.match(card, pattern);
      await writeFile(file, card.replace(pattern, fixture.field + ": " + JSON.stringify(fixture.value)));
      const { findings } = await checkAgentCards(root, fixture.name);
      assert.ok(findings.some(({ detail }) => detail === fixture.detail));
    } finally {
      const target = await realpath(root);
      if (path.dirname(target) === parent && path.basename(target).startsWith("tenet-agent-check-")) {
        await rm(target, { recursive: true, force: true });
      }
    }
  });
}

test("[R-013] changed pins and findings outside the assigned paths are refused", () => {
  const input = {
    role: "judge", expectedDigest: "sha256:pinned", actualDigest: "sha256:changed",
    allowedPaths: ["src/**"], resultPaths: ["docs/unassigned.md"],
  };
  assert.deepEqual(validateAgentAssignment(input), [
    "Card digest changed after assignment.", "Result is outside the assigned paths.",
  ]);
});

test("[R-015] agent check emits an advisory result and reports unknown cards", () => {
  const invoke = (card: string) => execFileSync(process.execPath, ["dist/cli.js", "agent", "check", card, "--json"], { encoding: "utf8" });
  const checked = JSON.parse(invoke("judge"));
  assert.equal(checked.ok, true);
  assert.equal(checked.result.valid, true);
  assert.equal(checked.result.cards[0]?.activation, "advisory");
  assert.throws(() => invoke("missing-card"), (error: { status: number; stdout: string }) => {
    assert.equal(error.status, 1);
    const refused = JSON.parse(error.stdout);
    assert.equal(refused.result.valid, false);
    return true;
  });
});

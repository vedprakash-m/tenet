import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { checkAgentCards } from "../../dist/commands/agent.js";

const kit = path.resolve("kit");
type Case = { case: string; trigger: string };
type Subject = { file: string; activate: Case[]; do_not_activate: Case[] };
const fixtures = JSON.parse(await readFile(path.join("test", "agents", "verifier-activation.json"), "utf8")) as Record<string, Subject>;

const read = async (file: string) => (await readFile(path.join(kit, file), "utf8")).replace(/\r\n/g, "\n");
const header = (text: string) => parse(/^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "") as Record<string, unknown>;

function listed(text: string, heading: string): string[] {
  const body = text.split("\n## " + heading + "\n")[1]?.split("\n## ")[0] ?? "";
  return body.split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2).replace(/\.$/, "").toLowerCase());
}

test("[R-012] the verifier card passes agent check as a read-only critic", async () => {
  const { cards, findings } = await checkAgentCards(kit, "verifier");
  assert.deepEqual(findings, []);
  assert.equal(cards[0]?.valid, true);
  const card = header(await read("agents/verifier.md"));
  assert.equal(card.kind, "critic");
  assert.deepEqual(card.tools, ["read", "search"]);
  assert.deepEqual(card.side_effects, { filesystem: "read-only", git: "none", network: "none" });
  assert.equal(card["x-activation"], undefined, "no activation claim without a model trial");
});

test("[R-012] agent check refuses a verifier that is not a critic", async () => {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(parent, "tenet-verifier-"));
  try {
    await cp(kit, root, { recursive: true });
    const file = path.join(root, "agents", "verifier.md");
    const card = (await readFile(file, "utf8"))
      .replace(/^kind: .*$/m, 'kind: "creator"')
      .replace(/^outputs: .*$/m, 'outputs: {"result_schema": "step-result", "writes": []}')
      .replace(/^(criteria|independence|finding_schema|abstain_when): .*\r?\n/gm, "")
      .replace(/^side_effects: .*$/m, 'side_effects: {"filesystem": "write-assigned-only", "git": "none", "network": "none"}');
    await writeFile(file, card);
    const { findings } = await checkAgentCards(root, "verifier");
    assert.ok(findings.some(({ detail }) => detail === "Card name, role, or kind differs from its assignment."));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("[R-012] the verifier answers with the outcome statuses and says unknown without proof", async () => {
  const text = await read("agents/verifier.md");
  for (const status of ["recovered", "partial", "no-change", "insufficient-exposure", "unknown"]) {
    assert.ok(text.includes("`" + status + "`"), status);
  }
  assert.match(text, /When proof is missing, say `unknown`/);
  assert.match(text, /Never approve/);
});

test("[R-012] the skill has its installed name, stays in budget and says to stop first", async () => {
  const text = await read("skills/stop-and-escalate/SKILL.md");
  assert.equal(header(text).name, "tenet-stop-and-escalate");
  assert.ok(Math.ceil(text.length / 4) <= 2000);
  assert.match(text, /tenet escalate --reason/);
  assert.match(text, /pull request/);
});

// Text check only: it shows that each case is decided by a written line, not that any model follows it.
for (const [name, subject] of Object.entries(fixtures)) {
  test("[R-012] " + name + " activation cases are decided by its written lists", async () => {
    const text = await read(subject.file);
    for (const [cases, heading, other] of [
      [subject.activate, "Activate when", "Do not activate when"],
      [subject.do_not_activate, "Do not activate when", "Activate when"],
    ] as const) {
      const lines = listed(text, heading);
      assert.ok(cases.length >= 2);
      for (const item of cases) {
        assert.ok(lines.includes(item.trigger), heading + ": " + item.case);
        assert.ok(!listed(text, other).includes(item.trigger), "contradiction: " + item.case);
      }
      assert.deepEqual(lines.filter((line) => !cases.some((item) => item.trigger === line)), [], "every listed line has a case");
    }
  });
}

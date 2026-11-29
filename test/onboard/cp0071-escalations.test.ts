import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { onboard } from "../../dist/onboard/assignment.js";
import { onboardingCard } from "../../dist/onboard/card.js";
import { check } from "../../dist/specs/check.js";
import { draftOutputPaths } from "../../dist/specs/front-matter.js";
import { board } from "../../dist/views/specs-board.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const policy = `standard: 0.1.0-alpha.0
kit_path: kit
paths: {records: tenet}
level: observe
specs:
  id_prefix: R
  documents:
    - {path: intent.md, level: L1}
`;

function specification(head: string): string {
  return `---
tenet: {spec: 1, doc: intent, level: L1, version: "0.1", owner: ved, drafted_at_rev: ${head}}
sections:
  requirements: {state: draft, digest: null, flags: []}
---
## Requirements
- R-1 Intent remains a specification. {origin: asked}
`;
}

function escalation(): string {
  return `---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, flags: []}
---
# Escalation: synthetic

## What was attempted

- Synthetic cited finding. {origin: observed; cites: src/app.ts:1}
`;
}

test("[AC-1] [AC-2] [CP-0071] board, card and assignment exclude escalations while unscoped check validates them", async (t) => {
  const repo = await tmpRepo("cp0071-spec-set");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", policy);
  await repo.write("kit/TENET.md", "# Kit\n");
  await repo.write("src/app.ts", "export const app = true;\n");
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "base"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const spec = "tenet/intent.md";
  const report = "tenet/packets/CP-TEST/escalations/E-0001.md";
  await repo.write(spec, specification(head));
  await repo.write(report, escalation());
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "spec and escalation"]);
  const draftedAt = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write(
    spec,
    specification(head).replace(head, draftedAt),
  );
  repo.git(["add", spec]);
  repo.git(["commit", "-qm", "refresh draft stamp"]);

  await onboard({ cwd: repo.path, inventoryOnly: true });
  const assignmentPath = path.join(repo.path, ".tenet", "onboard", "assignment.json");
  const assignment = JSON.parse(await readFile(assignmentPath, "utf8")) as {
    output: { paths: string[] };
  };
  assignment.output.paths = [spec, report];
  await writeFile(assignmentPath, `${JSON.stringify(assignment, null, 2)}\n`);

  const view = await board({ cwd: repo.path });
  assert.deepEqual([...new Set(view.specs.map(({ path }) => path))], [spec]);
  assert.ok(view.specs.every(({ path }) => !path.includes("/escalations/")));
  assert.deepEqual(await draftOutputPaths(repo.path, "tenet"), [spec]);

  const card = await onboardingCard({ cwd: repo.path });
  assert.match(card, /tenet\/intent\.md/);
  assert.doesNotMatch(card, /E-0001|Synthetic cited finding/);

  const normal = await check({ cwd: repo.path });
  assert.ok(normal.findings.some((finding) =>
    finding.file === report && finding.code === "TN-SPEC-MISSING-ID"));
  const explicit = await check({ cwd: repo.path, paths: [report] });
  assert.deepEqual(
    normal.findings.filter((finding) => finding.file === report),
    explicit.findings.filter((finding) => finding.file === report),
  );
});

test("[AC-3] [CP-0071] the repository board contains no escalation paths", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const view = await board({ cwd: root });
  assert.equal(view.specs.some(({ path }) =>
    path.startsWith("tenet/packets/") && path.includes("/escalations/")), false);
});

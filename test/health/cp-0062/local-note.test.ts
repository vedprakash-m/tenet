import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { run as runCli } from "../../../dist/cli.js";
import { fakeTty } from "../../helpers/fakeTty.ts";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

// CP-0062: the local preview cannot see the automatic limits, and says so only when the project turned them on.
const line = "automatic health limits: judged only by the recorder; this preview uses the reviewed baseline";

for (const [setting, said] of [["true", true], ["false", false], [undefined, false]] as const) {
  test(`[R-175] verify --local with auto_tighten ${setting ?? "absent"}`, async (t) => {
    const repo = await tmpRepo("cp0062-local");
    t.after(repo.cleanup);
    await repo.write("tenet.yaml", ["standard: 0.1.0-alpha.0", "kit_path: kit", "level: observe", "paths: {records: tenet}",
      "specs: {id_prefix: R}", "checks: {unit: {run: node --version, report: junit}}",
      ...(setting ? [`health: {auto_tighten: ${setting}, indicators: {}}`] : []), ""].join("\n"));
    await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
    repo.git(["add", "-A"]);
    repo.git(["commit", "-qm", "base"]);
    const io = fakeTty();
    await runCli(["verify", "--run-checks", "--local"], { cwd: repo.path, ...io, checkEnvironment: false });
    const output = io.stdout.text;
    assert.match(output, /check/i, output + io.stderr.text);
    assert.equal(output.split(line).length - 1, said ? 1 : 0, output);
  });
}

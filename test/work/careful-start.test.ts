import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { projectNextActions } from "../../dist/views/next.js";
import { workAssign } from "../../dist/work/assignments.js";
import { workNew } from "../../dist/work/operations.js";
import { workMove } from "../../dist/work/records.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

test("careful intake names the next legal station", () => {
	const work = { alias: "CP-0001", id: "CP-0001", station: "intake", status: "active", lane: "careful", endpoint: null };
	assert.deepEqual(projectNextActions(work, []), [{
		who: "agent", action: "move", command: "tenet move --work CP-0001 --to define",
	}]);
});

test("new work does not reuse an alias held by another local branch", async (t) => {
	const repo = await tmpRepo("careful-alias");
	t.after(repo.cleanup);
	await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
	await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\nchecks: {}\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-qm", "initial"]);
	repo.git(["branch", "tenet/CP-0001-existing"]);
	const result = await workNew({ title: "A second careful change", type: "feature", workType: "feature", lane: "careful", base: "HEAD" }, { cwd: repo.path });
	assert.equal(result.result.work?.alias, "CP-0002");
	assert.equal(result.result.next?.command, "tenet move --work CP-0002 --to define");
	await assert.rejects(workAssign("CP-0002", { step: "shape" }, { cwd: repo.path }), (error) => {
		assert.match(error.fix, /tenet move --to define.*tenet assign --step shape/);
		return true;
	});
	await assert.rejects(workMove("CP-0002", "shape", undefined, { cwd: repo.path }), (error) => {
		assert.match(error.fix, /tenet move --work CP-0002 --to define/);
		return true;
	});
});

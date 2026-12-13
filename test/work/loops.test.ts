import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { packLoopFindings } from "../../dist/specs/pack-loops.js";
import type { Loop } from "../../dist/types/generated.js";
import { packLoopRoute } from "../../dist/work/operations.js";

const loops = ["define", "build", "verify", "fix"] as const;

test("the CP-0020 loops are valid pack loops", async () => {
	assert.deepEqual(await packLoopFindings(process.cwd()), []);
});

test("verify and fix loops use the later-wins command and routes", async () => {
	const verify = parse(
		await readFile(path.join("kit", "loops", "verify.yaml"), "utf8"),
	) as {
		steps: Array<{ id: string; run?: string; kind: string; inputs?: string[] }>;
	};
	const fix = parse(
		await readFile(path.join("kit", "loops", "fix.yaml"), "utf8"),
	) as {
		steps: Array<{
			id: string;
			run?: string;
			kind: string;
			inputs?: string[];
			"x-lane-inputs"?: Record<string, string[]>;
		}>;
	};
	assert.deepEqual(
		verify.steps.map((step) => step.id),
		["checks", "inspect", "next", "decide", "back"],
	);
	assert.equal(
		verify.steps.find((step) => step.id === "checks")?.run,
		"verify --run-checks --local --work {work}",
	);
	assert.deepEqual(verify.steps.find((step) => step.id === "inspect")?.inputs, [
		"result",
		"card",
		"definition",
		"criteria",
	]);
	assert.equal(
		fix.steps.find((step) => step.id === "checks")?.run,
		"verify --run-checks --local --work {work}",
	);
	assert.deepEqual(fix.steps.find((step) => step.id === "repair")?.inputs, [
		"assignment",
		"context",
		"tests",
		"findings",
	]);
	assert.deepEqual(
		fix.steps.find((step) => step.id === "repair")?.["x-lane-inputs"],
		{
			quick: ["assignment", "context", "findings"],
			careful: ["assignment", "context", "tests", "findings"],
			deep: ["assignment", "context", "tests", "findings"],
		},
	);
});

test("all shipped loop files name their station loop", async () => {
	for (const name of loops) {
		const loop = parse(
			await readFile(path.join("kit", "loops", `${name}.yaml`), "utf8"),
		) as {
			loop: string;
			kind: string;
		};
		assert.equal(loop.loop, name);
		assert.equal(loop.kind, name === "fix" ? "fix" : "station");
	}
});

test("fix:work uses the fix loop's one-round increment", async () => {
	const fixture = JSON.parse(
		await readFile(path.join("test", "work", "fix-target", "fixture.json"), "utf8"),
	) as { station: string; target: string; round_delta: number; loop: string };
	const station = parse(
		await readFile(path.join("kit", "loops", `${fixture.station}.yaml`), "utf8"),
	) as {
		steps: Array<{ id: string; on?: { refuse?: { goto?: string } } }>;
	};
	const repair = parse(
		await readFile(path.join("kit", "loops", `${fixture.loop}.yaml`), "utf8"),
	) as {
		steps: Array<{ id: string; set?: { rounds?: number | string } }>;
	};
	assert.equal(station.steps.find((step) => step.id === "next")?.on?.refuse?.goto, fixture.target);
	assert.equal(
		Number(repair.steps.find((step) => step.id === "count")?.set?.rounds),
		fixture.round_delta,
	);
});

test("advisory refusal takes the route's advance edge", async () => {
	const fixture = JSON.parse(
		await readFile(path.join("test", "work", "disposition-routing", "fixture.json"), "utf8"),
	) as {
		verdict: "refuse";
		disposition: "advises";
		route: "advance";
		failure_count_delta: number;
	};
	const loop = parse(await readFile(path.join("kit", "loops", "build.yaml"), "utf8")) as Loop;
	const routed = packLoopRoute(loop, fixture);
	const route = loop.steps.find((step) => step.kind === "route");
	assert.equal(routed.edge, fixture.route);
	assert.equal(route?.kind === "route" ? route.on[routed.edge] : undefined, routed.target);
	assert.equal(fixture.failure_count_delta, 0);
});

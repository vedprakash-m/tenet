import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

const [, , settingsFile, , , assignmentFile] = process.argv;
const settings = JSON.parse(await readFile(settingsFile, "utf8"));
const assignment = JSON.parse(await readFile(assignmentFile, "utf8"));
const { station, step, work } = assignment;
await appendFile(settings.log, station + "/" + step + "\n");

const digest = async (file) => createHash("sha256").update(await readFile(file)).digest("hex");
const output = async (file) => file.replaceAll("\\", "/") + "@sha256:" + await digest(file);
function git(...args) {
  const result = spawnSync("git", args, { encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
async function check(expected) {
  // The project's own check, as an agent runs it: it leaves a report, pytest's cache and bytecode behind.
  const report = ".tenet/reports/test.xml";
  assert.deepEqual(await readdir(path.dirname(report)), [], "The runner provides an empty report folder.");
  const result = spawnSync(settings.python, ["-m", "pytest", "--junitxml=" + report], {
    encoding: "utf8", windowsHide: true, timeout: 30_000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "" },
  });
  assert.ifError(result.error);
  assert.equal(result.status, expected, result.stderr + result.stdout);
  const xml = await readFile(report, "utf8");
  await writeFile(path.join(path.dirname(settings.log), step + ".xml"), xml);
  assert.match(xml, /name="test_tenet_AB_1_answer"/);
  assert.doesNotMatch(xml, /<error\b/);
  if (expected === 1) assert.match(xml, /<failure\b/);
  else assert.doesNotMatch(xml, /<failure\b/);
}

let result;
if (station === "define" && step === "shape") {
  const packets = "tenet/packets";
  const packet = (await readdir(packets)).find((name) => name.startsWith(work + "-"));
  assert.ok(packet, work);
  const definition = path.join(packets, packet, "definition.md");
  const criteria = path.join(packets, packet, "criteria.json");
  await writeFile(definition, [
    "---", "allowed_paths: [" + settings.project + "/**, tests/**]", "---",
    "# Definition", "", "Implements: R-1", "", "- AB-1 The sample answer is three.", "",
  ].join("\n"));
  await writeFile(criteria, JSON.stringify({
    schema_version: 1, work, implements: ["R-1"],
    acceptance: [{
      id: "AB-1", text: "The sample answer is three.", class: "behavior",
      methods: ["test"], pass_rule: "binary", test_ids: ["tenet_AB_1"],
    }],
  }, null, 2) + "\n");
  result = { outputs: [await output(definition), await output(criteria)], summary: { status: "complete" } };
} else if (station === "define" && step === "tests") {
  await mkdir(path.dirname(settings.testFile), { recursive: true });
  await writeFile(settings.testFile, settings.testSource);
  await check(1);
  result = { outputs: [await output(settings.testFile)], summary: { status: "complete" },
    evidence: ["AB-1 fails its Python assertion before the change."] };
} else if (station === "build" && step === "work") {
  await writeFile(settings.sourceFile, settings.candidateSource);
  await check(0);
  result = { outputs: [await output(settings.sourceFile)], summary: { status: "complete" } };
} else if (step === "review" || step === "inspect") {
  result = { outputs: [], summary: { findings: [], status: "complete" },
    "x-judge": { judged_commit: git("rev-parse", "HEAD"), judged_tree: git("rev-parse", "HEAD^{tree}"),
      verdict: "accept", findings: [] } };
} else {
  throw new Error("Unexpected runner step " + station + "/" + step);
}

console.log(JSON.stringify(result));

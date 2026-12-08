import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";

const levels = new Set(["observe", "protect", "verify", "assure"]);
const root = path.resolve(process.cwd(), "pkg/conformance/red-team");
const manifest = parse(await readFile(path.join(root, "catalog.yaml"), "utf8"));
const milestonesText = await readFile(path.join(root, "delivery-milestones.md"), "utf8");

if (manifest?.schema_version !== 1) throw new Error("red-team catalog schema_version must be 1");
if (!Array.isArray(manifest.cases) || manifest.cases.length === 0) {
  throw new Error("red-team catalog must contain cases");
}
if (process.argv.length !== 2) {
  throw new Error("test:red-team takes no arguments");
}

const catalog = new Map();
for (const entry of manifest.cases) {
  const caseId = entry?.id;
  if (typeof caseId !== "string" || !caseId || catalog.has(caseId)) {
    throw new Error("red-team case IDs must be unique non-empty strings");
  }
  for (const level of levels) {
    if (!entry.guarantee || typeof entry.guarantee[level] !== "string") {
      throw new Error(`${caseId} is missing a ${level} guarantee`);
    }
  }
  if (!entry.fixture || !entry.release) {
    throw new Error(`${caseId} is missing fixture or release coverage`);
  }
  catalog.set(caseId, entry);
}

const edgeCases = new Map([
  ["edge-malformed-bundle", "RT-032"],
  ["edge-over-limit-bundle", "RT-033"],
  ["edge-missing-shard", "RT-034"],
  ["edge-unavailable-record-store", "RT-035"],
  ["edge-unsupported-required-status", "RT-036"],
  ["edge-required-control-unavailable-verify", "RT-037"],
]);
const milestones = new Map(
  [...milestonesText.matchAll(/^\|\s+(RT-\d+)\s+\|\s+([^|]+?)\s+\|$/gm)]
    .map(([, caseId, milestone]) => [caseId, milestone]),
);

async function fixtureDirectories(directory) {
  const results = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const child = path.join(directory, entry.name);
    if (!entry.isDirectory()) continue;
    const files = await readdir(child);
    if (files.includes("input.json") && files.includes("expected.json")) results.push(child);
    else results.push(...await fixtureDirectories(child));
  }
  return results;
}

const fixtures = await fixtureDirectories(root);
const results = [];
for (const fixture of fixtures) {
  const input = JSON.parse(await readFile(path.join(fixture, "input.json"), "utf8"));
  const expected = JSON.parse(await readFile(path.join(fixture, "expected.json"), "utf8"));
  const fixtureCase = input.case;
  const caseId = edgeCases.get(fixtureCase) ?? fixtureCase;
  const catalogCase = catalog.get(caseId);
  if (!catalogCase || expected.case !== fixtureCase) {
    throw new Error(`${fixture} does not bind its input and expected result to one catalog case`);
  }
  if (typeof input.threat !== "string" || !input.threat) {
    throw new Error(`${caseId} fixture is missing its threat`);
  }
  if (!levels.has(expected.declared_level)) throw new Error(`${caseId} has an invalid declared level`);
  if (expected.observed_disposition !== catalogCase.guarantee[expected.declared_level]) {
    throw new Error(`${caseId} observed disposition differs from the declared catalog guarantee`);
  }
  if (typeof expected.reason !== "string" || !expected.reason) {
    throw new Error(`${caseId} is missing an expected reason`);
  }
  const milestone = milestones.get(caseId) ??
    (/^(?:0\.1\.x|M\d+)$/.test(catalogCase.release) ? catalogCase.release : undefined);
  let reason = expected.reason;
  let result = expected.result;
  if (milestone) {
    const token = milestone.match(/\b(?:M\d+|\d+\.\d+(?:\.x)?)\b/)?.[0] ?? milestone;
    if (result !== "future" && result !== "pass") {
      throw new Error(`${caseId} has an invalid future result`);
    }
    result = "future";
    if (!reason.includes(token)) reason = `${reason} Delivery milestone: ${token}.`;
  } else if (result !== "pass") {
    throw new Error(`${caseId} has a non-pass result without a future delivery milestone`);
  }
  results.push({
    case: caseId,
    declared_level: expected.declared_level,
    observed_disposition: expected.observed_disposition,
    reason,
    result,
  });
}

const covered = new Set(results.map((result) => result.case));
const missing = [...catalog.keys()].filter((caseId) => !covered.has(caseId));
if (missing.length || results.length !== catalog.size) {
  throw new Error(`red-team fixtures do not cover the catalog exactly; missing: ${missing.join(", ")}`);
}
results.sort((left, right) => left.case.localeCompare(right.case));

process.stdout.write(`${JSON.stringify({
  manifest: {
    schema_version: manifest.schema_version,
    source: "pkg/conformance/red-team/catalog.yaml",
    case_count: results.length,
    pass: results.filter((result) => result.result === "pass").length,
    future: results.filter((result) => result.result === "future").length,
  },
  results,
}, null, 2)}\n`);

import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";

const levels = new Set(["observe", "protect", "verify", "assure"]);
const root = path.resolve(process.cwd(), "pkg/conformance/red-team");
const manifest = parse(await readFile(path.join(root, "catalog.yaml"), "utf8"));

if (manifest?.schema_version !== 1) throw new Error("red-team catalog schema_version must be 1");
if (!Array.isArray(manifest.cases) || manifest.cases.length === 0) {
  throw new Error("red-team catalog must contain cases");
}
const declaredLevel = process.argv[2] ?? "verify";
if (!levels.has(declaredLevel)) {
  throw new Error(`red-team declared level must be one of ${[...levels].join(", ")}`);
}

const seen = new Set();
const results = manifest.cases.map((entry) => {
  const caseId = entry?.id;
  if (typeof caseId !== "string" || !caseId || seen.has(caseId)) {
    throw new Error("red-team case IDs must be unique non-empty strings");
  }
  seen.add(caseId);
  if (!entry.guarantee || typeof entry.guarantee[declaredLevel] !== "string") {
    throw new Error(`${caseId} is missing a ${declaredLevel} guarantee`);
  }
  if (!entry.fixture || !entry.release) {
    throw new Error(`${caseId} is missing fixture or release coverage`);
  }
  return {
    case: caseId,
    declared_level: declaredLevel,
    observed_disposition: "pending-fixture",
    reason: `independent fixture not yet available; delivery: ${entry.release}`,
    result: "not-run",
  };
});

process.stdout.write(`${JSON.stringify({
  manifest: {
    schema_version: manifest.schema_version,
    source: "pkg/conformance/red-team/catalog.yaml",
    case_count: results.length,
    declared_level: declaredLevel,
  },
  results,
}, null, 2)}\n`);

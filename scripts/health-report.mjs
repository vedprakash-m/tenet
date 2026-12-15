import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { mapDiff } from "../dist/core/diff-mapper.js";
import { git } from "../dist/core/git.js";
import { jcs, sha256 } from "../dist/core/hash.js";
import { match } from "../dist/policy/index.js";
import { healthScopeDigest } from "../dist/verify/health.js";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DRAFT_AREA = {
  source: "tenet.yaml",
  paths: ["src/**"],
  patterns: ["src/**"],
  owners: ["ved"],
};

export const DRAFT_MODULES = {
  types: { paths: ["src/types/**"], area: "src" },
  core: { paths: ["src/core/**"], area: "src" },
  policy: { paths: ["src/policy/**"], area: "src" },
  specs: { paths: ["src/specs/**"], area: "src" },
  onboard: { paths: ["src/onboard/**"], area: "src" },
  context: { paths: ["src/context/**"], area: "src" },
  reports: { paths: ["src/reports/**"], area: "src" },
  kernel: { paths: ["src/kernel/**"], area: "src" },
  verify: { paths: ["src/verify/**"], area: "src" },
  views: { paths: ["src/views/**"], area: "src" },
  bindings: { paths: ["src/bindings/**"], area: "src" },
  mcp: { paths: ["src/mcp/**"], area: "src" },
  install: { paths: ["src/install/**"], area: "src" },
  work: { paths: ["src/work/**"], area: "src" },
  commands: { paths: ["src/commands/**"], area: "src" },
  entry: { paths: ["src/cli.ts", "src/sdk.ts"], area: "src" },
};

export const DRAFT_INDICATORS = {
  "changed-line-coverage": {
    area: "src",
    check: "coverage",
    mode: "advise",
    scope_globs: ["src/**/*.ts"],
    exclude_globs: ["src/types/generated.ts"],
    kind: "scalar",
    population: "touched",
    unit: "ratio",
    direction: "up",
    tolerance: { kind: "absolute", value: 0.05 },
    low_sample_under: 20,
  },
  "cognitive-complexity": {
    area: "src",
    check: "complexity",
    mode: "advise",
    scope_globs: ["src/**/*.ts"],
    exclude_globs: ["src/types/generated.ts"],
    kind: "finding_set",
    scope: "touched_lines",
    rule_scope: "cognitive-complexity",
    max_new: 0,
  },
  "architecture-cycles": {
    area: "src",
    check: "architecture",
    mode: "advise",
    scope_globs: ["src/**/*.ts"],
    exclude_globs: [],
    kind: "finding_set",
    scope: "area",
    rule_scope: "architecture",
    max_new: 0,
  },
};

const ascii = (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right));
const normalizeWhitespace = (text) => text.replaceAll("\r\n", "\n").replace(/[ \t]+/g, " ");
const portablePath = (filename) => filename.replaceAll("\\", "/");
const digestOf = (value) => `sha256:${sha256(jcs(value))}`;

export function computeConfigDigests(root = DEFAULT_ROOT) {
  const readNormalized = (rel) => readFileSync(path.join(root, ...rel.split("/")), "utf8").replaceAll("\r\n", "\n");
  return {
    coverage: digestOf({
      "package.json": JSON.parse(readNormalized("package.json")).scripts.coverage,
      "scripts/coverage-lcov.mjs": readNormalized("scripts/coverage-lcov.mjs"),
      "scripts/run-tests.mjs": readNormalized("scripts/run-tests.mjs"),
    }),
    complexity: digestOf({
      "biome.json": JSON.parse(readNormalized("biome.json")),
    }),
    architecture: digestOf({
      modules: DRAFT_MODULES,
    }),
  };
}

export function packageVersion(name, root = DEFAULT_ROOT) {
  const pkg = JSON.parse(readFileSync(path.join(root, "node_modules", ...name.split("/"), "package.json"), "utf8"));
  return String(pkg.version);
}

export function listSrcFiles(root = DEFAULT_ROOT, exclude = []) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith(".ts")) {
        const rel = portablePath(path.relative(root, full));
        if (match({ include: ["src/**/*.ts"], exclude }, rel)) out.push(rel);
      }
    }
  };
  walk(path.join(root, "src"));
  return out.sort(ascii);
}

function portableSource(filename, root = DEFAULT_ROOT) {
  const normalized = portablePath(filename);
  if (normalized.startsWith("src/")) return normalized;
  const absolute = path.isAbsolute(filename) ? filename : path.resolve(root, filename);
  const relative = path.relative(root, absolute).replaceAll("\\", "/");
  return relative.startsWith("..") ? normalized : relative;
}

function recordDaLine(fileMap, rawData) {
  const [numStr, hitsStr] = rawData.split(",");
  const num = Number(numStr);
  const hits = Number(hitsStr);
  if (Number.isSafeInteger(num) && Number.isFinite(hits)) {
    fileMap.set(num, (fileMap.get(num) ?? false) || hits > 0);
  }
}

export function parseLcovLines(lcovText, root = DEFAULT_ROOT) {
  const byFile = new Map();
  let currentFile;
  for (const rawLine of lcovText.replaceAll("\r\n", "\n").split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("SF:")) {
      currentFile = portableSource(line.slice(3), root);
      if (!byFile.has(currentFile)) byFile.set(currentFile, new Map());
    } else if (line.startsWith("DA:") && currentFile) {
      recordDaLine(byFile.get(currentFile), line.slice(3));
    } else if (line === "end_of_record") {
      currentFile = undefined;
    }
  }
  return byFile;
}

export function overallSrcCoverage(lcovText, exclude = ["src/types/generated.ts"], root = DEFAULT_ROOT) {
  const byFile = parseLcovLines(lcovText, root);
  let covered = 0;
  let total = 0;
  for (const [file, lines] of byFile) {
    if (!match({ include: ["src/**/*.ts"], exclude }, file)) continue;
    for (const hit of lines.values()) {
      total += 1;
      if (hit) covered += 1;
    }
  }
  return { numerator: covered, denominator: total };
}

function collectFileUncovered(file, hunks, lineHits, uncovered) {
  let numerator = 0;
  let denominator = 0;
  const seenLines = new Set();
  for (const hunk of hunks) {
    for (let line = hunk.newStart; line < hunk.newStart + hunk.newCount; line += 1) {
      if (seenLines.has(line) || !lineHits.has(line)) continue;
      seenLines.add(line);
      denominator += 1;
      if (lineHits.get(line)) numerator += 1;
      else uncovered.push({ file, line });
    }
  }
  return { numerator, denominator };
}

export async function buildCoverageReport({ root = DEFAULT_ROOT, base, head, lcovText, changes: precomputedChanges }) {
  const indicator = DRAFT_INDICATORS["changed-line-coverage"];
  const analyzedPaths = listSrcFiles(root, indicator.exclude_globs);
  const byFile = parseLcovLines(lcovText, root);
  const changes = precomputedChanges ?? (await mapDiff(base, head, root)).changes;

  let numerator = 0;
  let denominator = 0;
  const uncovered = [];

  for (const change of changes) {
    const file = change.after;
    if (!file || change.is_binary) continue;
    if (!match({ include: indicator.scope_globs, exclude: indicator.exclude_globs }, file)) continue;
    const lineHits = byFile.get(file);
    if (!lineHits) continue;
    const counts = collectFileUncovered(file, change.hunks, lineHits, uncovered);
    numerator += counts.numerator;
    denominator += counts.denominator;
  }

  return {
    report: {
      schema_version: 1,
      coverage: { complete: true, analyzed_paths: analyzedPaths },
      scope_digest: healthScopeDigest(indicator, DRAFT_AREA),
      entries: [
        {
          area: "src",
          indicator: "changed-line-coverage",
          kind: "scalar",
          population: "touched",
          unit: "ratio",
          direction: "up",
          numerator,
          denominator,
        },
      ],
    },
    uncovered,
  };
}

export function runBiomeComplexityFindings(root = DEFAULT_ROOT) {
  const indicator = DRAFT_INDICATORS["cognitive-complexity"];
  const analyzedPaths = listSrcFiles(root, indicator.exclude_globs);
  const biome = path.join(root, "node_modules", "@biomejs", "biome", "bin", "biome");
  const rawPath = path.join(root, ".tenet", "health", `.complexity.raw.${process.pid}.json`);
  mkdirSync(path.dirname(rawPath), { recursive: true });
  try {
    const result = spawnSync(
      process.execPath,
      [
        biome,
        "lint",
        "--only=complexity/noExcessiveCognitiveComplexity",
        "--diagnostic-level=info",
        "--max-diagnostics=none",
        "--reporter=json",
        `--reporter-file=${rawPath}`,
        "src",
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(result.stderr || result.stdout || "Biome complexity check failed");
    }
    const raw = JSON.parse(readFileSync(rawPath, "utf8"));
    const lineCache = new Map();
    const lineText = (file, line) => {
      if (!lineCache.has(file)) {
        lineCache.set(file, readFileSync(path.join(root, ...file.split("/")), "utf8").replaceAll("\r\n", "\n").split("\n"));
      }
      return lineCache.get(file)[line - 1] ?? "";
    };
    const findings = [];
    for (const diagnostic of raw.diagnostics) {
      if (diagnostic.category !== "lint/complexity/noExcessiveCognitiveComplexity") continue;
      const file = portablePath(diagnostic.location.path);
      if (!match({ include: indicator.scope_globs, exclude: indicator.exclude_globs }, file)) continue;
      const line = diagnostic.location.start.line;
      findings.push({
        rule_id: "lint/complexity/noExcessiveCognitiveComplexity",
        file,
        line,
        end_line: line,
        snippet_hash: `sha256:${sha256(normalizeWhitespace(lineText(file, line)))}`,
        hint: diagnostic.description || `cognitive complexity diagnostic (line ${line})`,
      });
    }
    findings.sort((a, b) => ascii(a.file, b.file) || a.line - b.line || ascii(a.snippet_hash, b.snippet_hash));
    return {
      schema_version: 1,
      coverage: { complete: true, analyzed_paths: analyzedPaths },
      scope_digest: healthScopeDigest(indicator, DRAFT_AREA),
      entries: [
        {
          area: "src",
          indicator: "cognitive-complexity",
          kind: "finding_set",
          findings,
        },
      ],
    };
  } finally {
    rmSync(rawPath, { force: true });
  }
}

function moduleOf(relFile) {
  if (relFile === "src/cli.ts" || relFile === "src/sdk.ts") return "entry";
  const parts = relFile.split("/");
  return parts[1] && Object.hasOwn(DRAFT_MODULES, parts[1]) ? parts[1] : undefined;
}

function importSpecifierOf(node) {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
    return node.moduleSpecifier.text;
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
    return node.arguments[0].text;
  }
  return undefined;
}

function collectFileModuleEdges(root, relFile, fromModule, edgeKeys, edges) {
  const full = path.join(root, ...relFile.split("/"));
  const sf = ts.createSourceFile(relFile, readFileSync(full, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const visit = (node) => {
    const spec = importSpecifierOf(node);
    if (spec?.startsWith(".")) {
      const resolved = portablePath(path.relative(root, path.resolve(path.dirname(full), spec))).replace(/\.js$/, ".ts");
      const toModule = moduleOf(resolved);
      if (toModule && toModule !== fromModule) {
        const key = `${fromModule}->${toModule}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edges.push({ from_module: fromModule, to_module: toModule });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function buildArchitectureReport(root = DEFAULT_ROOT) {
  const indicator = DRAFT_INDICATORS["architecture-cycles"];
  const files = listSrcFiles(root, []);
  const edgeKeys = new Set();
  const edges = [];

  for (const relFile of files) {
    const fromModule = moduleOf(relFile);
    if (fromModule) collectFileModuleEdges(root, relFile, fromModule, edgeKeys, edges);
  }

  edges.sort((a, b) => ascii(a.from_module, b.from_module) || ascii(a.to_module, b.to_module));
  const modules = Object.keys(DRAFT_MODULES).sort(ascii);
  return {
    schema_version: 1,
    coverage: { complete: true, analyzed_modules: modules },
    scope_digest: healthScopeDigest(indicator, DRAFT_AREA),
    entries: [
      {
        area: "src",
        indicator: "architecture-cycles",
        kind: "finding_set",
        findings: [],
        architecture_graph: {
          modules,
          edges,
          module_map_digest: digestOf(DRAFT_MODULES),
        },
      },
    ],
  };
}

async function main() {
  const args = process.argv.slice(2);
  const onlyIndex = args.indexOf("--indicator");
  const only = onlyIndex >= 0 ? args[onlyIndex + 1] : undefined;
  const baseIdx = args.indexOf("--base");
  const headIdx = args.indexOf("--head");
  const head = headIdx >= 0 ? args[headIdx + 1] : "HEAD";
  const base = baseIdx >= 0 ? args[baseIdx + 1] : (await git(["rev-parse", "HEAD^"], { cwd: DEFAULT_ROOT })).trim();
  const outDir = path.join(DEFAULT_ROOT, ".tenet", "health");
  mkdirSync(outDir, { recursive: true });

  if (!only || only === "coverage") {
    const lcovText = readFileSync(path.join(outDir, "coverage.lcov"), "utf8");
    const { report } = await buildCoverageReport({ root: DEFAULT_ROOT, base, head, lcovText });
    writeFileSync(path.join(outDir, "coverage-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
  if (!only || only === "complexity") {
    const report = runBiomeComplexityFindings(DEFAULT_ROOT);
    writeFileSync(path.join(outDir, "complexity-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
  if (!only || only === "architecture") {
    const report = buildArchitectureReport(DEFAULT_ROOT);
    writeFileSync(path.join(outDir, "architecture-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  await main();
}

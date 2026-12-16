import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { stringify as stringifyYaml } from "yaml";
import {
  blockMarker,
  blockRange,
  decodeJson,
  deleteJsonPointerBytes,
  localManifestJson,
  manifestJson,
  pendingJson,
  pointerParts,
  pointerValue,
  replaceBlock,
  setJsonPointerBytes,
  setPointer,
} from "../../dist/install/manifest.js";
import { loadKit, verifyLock } from "../../dist/policy/kit.js";
import { loadPolicy } from "../../dist/policy/load.js";
import { validate } from "../../dist/core/schema.js";
import { readYaml } from "../../dist/core/yaml.js";
import { HealthInputError, readHealthReport } from "../../dist/reports/health.js";
import type { InstallManifest, LocalManifest, PendingManifest } from "../../dist/install/types.js";
import { packageVersion } from "../helpers/packageVersion.ts";

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  const index = Math.floor(rng() * items.length);
  return items[index] as T;
}

function randomText(rng: () => number, minLen = 1, maxLen = 12): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789_-./ ";
  const len = minLen + Math.floor(rng() * (maxLen - minLen + 1));
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += alphabet[Math.floor(rng() * alphabet.length)];
  }
  return out.trim() || "item";
}

function joinWithEol(rng: () => number, lines: string[], mode: "lf" | "crlf" | "mixed", trailingSpaces: boolean): string {
  const mapped = lines.map((line) => (trailingSpaces ? `${line}${rng() > 0.5 ? "  " : "\t"}` : line));
  if (mode === "lf") return mapped.join("\n") + (rng() > 0.2 ? "\n" : "");
  if (mode === "crlf") return mapped.join("\r\n") + (rng() > 0.2 ? "\r\n" : "");
  return mapped
    .map((line, index) => `${line}${index < mapped.length - 1 ? (rng() > 0.5 ? "\r\n" : "\n") : (rng() > 0.5 ? "\r\n" : "")}`)
    .join("");
}

test("property: block parsers preserve non-block user text and round-trip across CRLF/LF/mixed, BOM, empty, and missing markers", () => {
  const rng = makeRng(20261215);
  const eolModes = ["lf", "crlf", "mixed"] as const;
  const kinds = ["yaml", "markdown"] as const;

  for (let i = 0; i < 120; i += 1) {
    const kind = pick(rng, kinds);
    const eolMode = pick(rng, eolModes);
    const useBom = rng() > 0.7;
    const trailingSpaces = rng() > 0.5;
    const isEmpty = i % 15 === 0;
    const hasExistingBlock = !isEmpty && rng() > 0.45;
    const partialBrokenMarker = !isEmpty && !hasExistingBlock && rng() > 0.7;

    const begin = blockMarker(kind, `0.${Math.floor(rng() * 5)}.0`);
    const end = kind === "markdown" ? "<!-- tenet:end -->" : "# tenet:end";
    const commentPrefix = kind === "markdown" ? "user-note: " : "# ";

    const prefixLines = isEmpty
      ? []
      : Array.from({ length: 1 + Math.floor(rng() * 3) }, () => `${commentPrefix}${randomText(rng)}`)
          .concat(partialBrokenMarker ? [end] : []);
    const suffixLines = isEmpty
      ? []
      : Array.from({ length: Math.floor(rng() * 3) }, () => `${commentPrefix}${randomText(rng)}`);

    const oldBlockLines = hasExistingBlock
      ? [begin, `${commentPrefix}old-rule-${i}`, end]
      : [];

    const prefixRaw = prefixLines.length > 0 ? joinWithEol(rng, prefixLines, eolMode, trailingSpaces) : "";
    const oldBlockRaw = oldBlockLines.length > 0 ? joinWithEol(rng, oldBlockLines, eolMode, false) : "";
    const suffixRaw = suffixLines.length > 0 ? joinWithEol(rng, suffixLines, eolMode, trailingSpaces) : "";

    let source = `${useBom ? "\uFEFF" : ""}${prefixRaw}`;
    if (hasExistingBlock) {
      if (source.length > 0 && !source.endsWith("\n")) source += eolMode === "crlf" ? "\r\n" : "\n";
      const oldRangeStart = source.length;
      source += oldBlockRaw;
      if (suffixRaw.length > 0 && !source.endsWith("\n")) source += eolMode === "crlf" ? "\r\n" : "\n";
      source += suffixRaw;
      const detected = blockRange(source, kind);
      assert.ok(detected, `expected blockRange to detect existing block on case ${i}`);
      assert.equal(detected.start, oldRangeStart);
    } else {
      source += suffixRaw;
      assert.equal(blockRange(source, kind), null, `expected missing block markers on case ${i}`);
    }

    const newBegin = blockMarker(kind, "0.4.0");
    const replacement = `${newBegin}\n${commentPrefix}managed-${i}\n${end}\n`;
    const first = replaceBlock(source, kind, replacement);

    if (useBom) assert.ok(first.content.startsWith("\uFEFF"), "UTF-8 BOM must be preserved");
    if (hasExistingBlock) {
      assert.ok(first.previous !== null, "expected previous block on replace");
    } else {
      assert.equal(first.previous, null);
    }

    // No user content outside Tenet's block is lost.
    const normContent = first.content.replaceAll("\r\n", "\n");
    for (const line of [...prefixLines, ...suffixLines]) {
      assert.ok(normContent.includes(line), `lost user line ${JSON.stringify(line)} on case ${i}`);
    }

    const afterRange = blockRange(first.content, kind);
    assert.ok(afterRange, `expected blockRange after replaceBlock on case ${i}`);
    assert.ok(afterRange.block.includes(`managed-${i}`));

    // Replacing the exact same block again must be idempotent when the file already ends with a newline.
    const second = replaceBlock(first.content, kind, replacement);
    assert.equal(second.content, first.content, `replaceBlock must be idempotent on case ${i}`);
    assert.equal(second.previous, afterRange.block);
  }
});

test("property: manifest and JSON pointer parsers round-trip and preserve formatting across generated inputs", () => {
  const rng = makeRng(987654321);

  for (let iter = 0; iter < 80; iter += 1) {
    const manifest: InstallManifest = {
      schema_version: 1,
      version: `0.${Math.floor(rng() * 5)}.${Math.floor(rng() * 10)}`,
      ...(rng() > 0.4 ? { "x-created-directories": [".tenet", ".agents", "dir-z", "dir-a"] } : {}),
      created: Array.from({ length: Math.floor(rng() * 4) }, (_, idx) => ({
        path: `file-${idx}-${randomText(rng, 2, 6).replaceAll(" ", "_")}.txt`,
        sha256: createHash("sha256").update(`item-${iter}-${idx}`).digest("hex"),
      })),
      blocks: Array.from({ length: Math.floor(rng() * 3) }, (_, idx) => ({
        path: `block-${idx}.md`,
        kind: rng() > 0.5 ? "markdown" : "yaml",
        marker: `<!-- tenet:begin v0.${idx}.0 -->`,
        previous_block: rng() > 0.5 ? null : `prev-${idx}`,
        prefix_sep: pick(rng, ["", "\n", "\r\n"] as const),
      })),
      keys: Array.from({ length: Math.floor(rng() * 3) }, (_, idx) => ({
        path: `.mcp-${idx}.json`,
        pointer: `/mcpServers/tenet~1${idx}~0key`,
        previous: rng() > 0.5 ? null : { command: "old" },
        installed: { command: "tenet", args: ["mcp"] },
      })),
    };

    const serialized = manifestJson(manifest);
    const decoded = decodeJson(serialized) as InstallManifest;
    assert.equal(decoded.schema_version, 1);
    assert.equal(decoded.version, manifest.version);
    assert.equal(decoded.created.length, manifest.created.length);
    assert.equal(decoded.blocks.length, manifest.blocks.length);
    assert.equal(decoded.keys.length, manifest.keys.length);
    assert.equal(manifestJson(decoded), serialized, "manifestJson round-trip must be canonical");

    const pending: PendingManifest = {
      schema_version: 1,
      operation: rng() > 0.5 ? "init" : "upgrade",
      started_at: "2026-12-15T00:00:00Z",
      plan: {
        created: ["a.txt"],
        blocks: [{ path: ".gitignore", kind: "yaml" }],
        keys: [],
        local_keys: [],
        hosts: [],
        ci_mode: "none",
        ci_reason: "local",
      },
      writes: [],
      manifest,
    };
    const pendingText = pendingJson(pending);
    assert.deepEqual(decodeJson(pendingText), pending);

    const local: LocalManifest = {
      schema_version: 1,
      profile_roots: { z: "/tmp/z", a: "/tmp/a" },
      keys: [
        {
          host: "vscode",
          path: "/tmp/a/mcp.json",
          pointer: "/servers/tenet",
          previous: null,
          installed: { command: "tenet" },
        },
      ],
    };
    const localText = localManifestJson(local);
    assert.equal(localManifestJson(decodeJson(localText) as LocalManifest), localText);

    // JSON pointer set/get/delete round-trip across CRLF/LF/mixed and trailing whitespace.
    const eol = pick(rng, ["\n", "\r\n"] as const);
    const escapedKey = `a/b~c${iter}`;
    const pointer = `/nested/${escapedKey.replaceAll("~", "~0").replaceAll("/", "~1")}`;
    assert.deepEqual(pointerParts(pointer), ["nested", escapedKey]);

    const rawJson = `{${eol}  "keep": "sibling-${iter}",${eol}  "nested": {${eol}    "other": [1, 2]${eol}  }${eol}}${rng() > 0.5 ? "   \n" : eol}`;
    const value = { enabled: true, label: randomText(rng) };
    const updated = setJsonPointerBytes(rawJson, pointer, value);
    const parsedUpdated = decodeJson(updated);
    assert.equal(parsedUpdated.keep, `sibling-${iter}`);
    assert.deepEqual(pointerValue(parsedUpdated, pointer), value);
    assert.deepEqual(pointerValue(parsedUpdated, "/nested/other"), [1, 2]);

    const removed = deleteJsonPointerBytes(updated, pointer);
    const parsedRemoved = decodeJson(removed);
    assert.equal(pointerValue(parsedRemoved, pointer), undefined);
    assert.equal(parsedRemoved.keep, `sibling-${iter}`);

    const objCopy: Record<string, unknown> = { keep: 1 };
    setPointer(objCopy, pointer, value);
    assert.deepEqual(pointerValue(objCopy, pointer), value);
  }

  for (const invalid of ["", "   \r\n  ", "[]", "\"str\"", "123", "\uFEFF{}"]) {
    assert.throws(() => decodeJson(invalid), SyntaxError);
  }
});

test("property: lock parser handles CRLF/LF/mixed, trailing whitespace, BOM, empty, and invalid inputs safely", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tenet-lock-prop-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  await mkdir(path.join(root, ".tenet", "kit"), { recursive: true });
  await cp(path.resolve("kit"), path.join(root, ".tenet", "kit"), { recursive: true });
  const policyText = [
    'standard: "~0.1.0-alpha.0"',
    "kit_path: .tenet/kit",
    "paths: { records: tenet }",
    "level: observe",
    "owners: [{ id: owner, name: Owner, roles: [owner] }]",
    "",
  ].join("\n");
  await writeFile(path.join(root, "tenet.yaml"), policyText, "utf8");
  const policy = await loadPolicy({ cwd: root });
  const kit = await loadKit(policy);

  const rng = makeRng(424242);
  const eolModes = ["lf", "crlf", "mixed"] as const;

  for (let i = 0; i < 30; i += 1) {
    const mode = pick(rng, eolModes);
    const useJson = i % 2 === 0;
    const useBom = i % 5 === 0;
    const baseLock = {
      schema_version: 1,
      package: "@vedprakash-m/tenet",
      version: packageVersion,
      integrity: `sha512-${"A".repeat(86)}==`,
      kit_sha256: kit.sha256,
      ...(rng() > 0.5 ? { "x-integrity-source": "local" } : {}),
    };
    const raw = useJson ? JSON.stringify(baseLock, null, 2) : stringifyYaml(baseLock);
    const formatted = `${useBom ? "\uFEFF" : ""}${joinWithEol(rng, raw.trimEnd().split(/\r?\n/), mode, rng() > 0.5)}`;
    await writeFile(path.join(root, "tenet.lock"), formatted, "utf8");

    const verified = await verifyLock({ cwd: root });
    assert.equal(verified.ok, true);
    assert.equal(verified.lock_sha256, kit.sha256);

    // Round-trip through readYaml preserves schema validity.
    const reparsed = await readYaml(path.join(root, "tenet.lock"));
    assert.equal(validate("lock", reparsed).ok, true);
  }

  const validIntegrity = `sha512-${"A".repeat(86)}==`;
  // Empty, whitespace-only, broken syntax, and mismatched hashes fail cleanly with structured policy codes.
  const badCases: Array<{ content: string; expectedCode: string }> = [
    { content: "", expectedCode: "TN-LOCK-INVALID" },
    { content: "   \r\n\t\n", expectedCode: "TN-LOCK-INVALID" },
    { content: ":\n  - [unclosed", expectedCode: "TN-LOCK-INVALID" },
    { content: stringifyYaml({ schema_version: 1, package: "@vedprakash-m/tenet", version: packageVersion, integrity: validIntegrity, kit_sha256: "0".repeat(64) }), expectedCode: "TN-LOCK-MISMATCH" },
    { content: stringifyYaml({ schema_version: 1, package: "@vedprakash-m/tenet", version: "0.0.0-wrong", integrity: validIntegrity, kit_sha256: kit.sha256 }), expectedCode: "TN-LOCK-MISMATCH" },
  ];

  for (const bad of badCases) {
    await writeFile(path.join(root, "tenet.lock"), bad.content, "utf8");
    await assert.rejects(
      () => verifyLock({ cwd: root }),
      (error: unknown) => (error as { code?: string }).code === bad.expectedCode,
    );
  }
});

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const ZERO_DIGEST = `sha256:${"a".repeat(64)}`;

function withEolAndBom(rng: () => number, text: string, forceBom = false): Uint8Array {
  const eol = pick(rng, ["\n", "\r\n"] as const);
  const normalized = text.replaceAll("\r\n", "\n").replaceAll("\n", eol);
  const body = Buffer.from(normalized, "utf8");
  return forceBom || rng() > 0.5 ? Buffer.concat([UTF8_BOM, body]) : body;
}

function assertMalformedHealth(format: "tenet-health-json" | "sarif" | "lcov", bytes: Uint8Array, expectedCode = "TN-REPORT-MALFORMED"): void {
  assert.throws(
    () => readHealthReport(format, bytes),
    (error: unknown) => error instanceof HealthInputError && error.code === expectedCode,
  );
}

function checkNativeHealth(rng: () => number): void {
  for (let i = 0; i < 40; i += 1) {
    const file = `src/mod_${i}/${randomText(rng, 2, 6).replaceAll(" ", "_")}.ts`;
    const findingCount = 1 + (i % 4);
    const findings = Array.from({ length: findingCount }, (_, idx) => {
      const line = 1 + idx * 5 + Math.floor(rng() * 3);
      return {
        rule_id: `rule-${idx}`,
        file: rng() > 0.5 ? `./${file}` : file.replaceAll("/", "\\"),
        line,
        end_line: line + (rng() > 0.5 ? 2 : 0),
        snippet_hash: `sha256:${createHash("sha256").update(`snip-${i}-${idx}`).digest("hex")}`,
        referenced_paths: rng() > 0.5 ? [`./src/ref_${idx}.ts`] : undefined,
      };
    });
    const payload = {
      schema_version: 1,
      coverage: { complete: true, analyzed_paths: [file] },
      scope_digest: ZERO_DIGEST,
      entries: [
        { kind: "finding_set", area: "core", indicator: "complexity", findings },
        {
          kind: "scalar",
          area: "core",
          indicator: "coverage",
          population: "area",
          unit: "pct",
          direction: "up",
          numerator: 10 + i,
          denominator: 20 + i,
        },
      ],
    };
    const parsed = readHealthReport("tenet-health-json", withEolAndBom(rng, JSON.stringify(payload, null, 2)));
    assert.equal(parsed.format, "tenet-health-json");
    if (parsed.format !== "tenet-health-json") throw new Error("unreachable");
    assert.equal(parsed.rawItems, findingCount);
    assert.equal(parsed.entries.length, 2);
    const fEntry = parsed.entries[0];
    assert.equal(fEntry?.kind, "finding_set");
    if (fEntry?.kind === "finding_set") {
      for (const f of fEntry.findings) {
        assert.equal(f.file, file);
        assert.ok(!f.referenced_paths || f.referenced_paths.every((p) => !p.startsWith("./") && !p.includes("\\")));
      }
    }
  }
  let deep: Record<string, unknown> = { leaf: 1 };
  for (let d = 0; d < 66; d += 1) deep = { child: deep };
  assertMalformedHealth("tenet-health-json", Buffer.from(JSON.stringify(deep), "utf8"));
  assertMalformedHealth("tenet-health-json", Buffer.from(JSON.stringify({ tolerance: { kind: "absolute", value: 0 } }), "utf8"));
  assertMalformedHealth("tenet-health-json", Buffer.from([0xff, 0xfe, 0xfd]));
  assertMalformedHealth("tenet-health-json", withEolAndBom(rng, "{broken", true));
  const tooMany = Array.from({ length: 20_001 }, () => ({
    rule_id: "r1",
    file: "src/a.ts",
    line: 1,
    end_line: 1,
    snippet_hash: ZERO_DIGEST,
  }));
  assertMalformedHealth("tenet-health-json", Buffer.from(JSON.stringify({
    schema_version: 1,
    coverage: { complete: true, analyzed_paths: ["src/a.ts"] },
    scope_digest: ZERO_DIGEST,
    entries: [{ kind: "finding_set", area: "a", indicator: "i", findings: tooMany }],
  }), "utf8"));
}

function checkSarifHealth(rng: () => number): void {
  for (let i = 0; i < 40; i += 1) {
    const file = `src/s_${i}/mod.ts`;
    const eolChoice = pick(rng, ["\r\n", "\n"] as const);
    const report = {
      version: "2.1.0",
      runs: [
        {
          properties: { coverage: { complete: true, analyzed_paths: [file] }, scope_digest: ZERO_DIGEST },
          results: [
            {
              ruleId: `lint-${i}`,
              message: { text: `msg${eolChoice}with\t\tspaces` },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: `./${encodeURIComponent("src")}/s_${i}/mod.ts` },
                    region: { startLine: 1 + (i % 10), endLine: 2 + (i % 10), snippet: { text: `a${eolChoice}\tb` } },
                  },
                },
              ],
            },
          ],
        },
      ],
    };
    const parsed = readHealthReport("sarif", withEolAndBom(rng, JSON.stringify(report, null, 2)));
    assert.equal(parsed.format, "sarif");
    if (parsed.format !== "sarif") throw new Error("unreachable");
    assert.equal(parsed.rawItems, 1);
    assert.equal(parsed.findings[0]?.file, file);
    assert.equal(parsed.coverage.complete, true);
  }
  for (const badSarif of [
    JSON.stringify({ version: "2.0.0", runs: [] }),
    JSON.stringify({ version: "2.1.0", runs: [] }),
    JSON.stringify({ version: "2.1.0", runs: [{ properties: { scope_digest: ZERO_DIGEST, coverage: { complete: true, analyzed_paths: ["a.ts"] } }, results: [{ ruleId: "r", locations: [] }] }] }),
    JSON.stringify({ version: "2.1.0", runs: [{ properties: { scope_digest: ZERO_DIGEST, coverage: { complete: true, analyzed_paths: ["../escape.ts"] } }, results: [] }] }),
    JSON.stringify({ version: "2.1.0", runs: [{ properties: { scope_digest: ZERO_DIGEST, coverage: { complete: true, analyzed_paths: ["a.ts"] } }, results: [{ ruleId: "r", locations: [{ physicalLocation: { artifactLocation: { uri: "%ZZ" }, region: { startLine: 1 } } }] }] }] }),
    JSON.stringify({ version: "2.1.0", runs: [{ properties: { scope_digest: ZERO_DIGEST, coverage: { complete: true, analyzed_paths: ["a.ts"] } }, results: Array.from({ length: 20_001 }, () => ({})) }] }),
  ]) {
    assertMalformedHealth("sarif", withEolAndBom(rng, badSarif));
  }
  assertMalformedHealth("sarif", Buffer.from(JSON.stringify({
    version: "2.1.0",
    runs: [
      { properties: { scope_digest: ZERO_DIGEST, coverage: { complete: true, analyzed_paths: ["a.ts"] } }, results: [] },
      { properties: { scope_digest: `sha256:${"b".repeat(64)}`, coverage: { complete: true, analyzed_paths: ["a.ts"] } }, results: [] },
    ],
  }), "utf8"), "TN-HEALTH-CONFIG-CHANGED");
}

function buildLcovCase(rng: () => number, i: number): { raw: string; expectedHit: number; lineCount: number } {
  const lineCount = 1 + (i % 6);
  const daLines: string[] = [];
  let expectedHit = 0;
  for (let l = 1; l <= lineCount; l += 1) {
    const hit1 = rng() > 0.5 ? 1 : 0;
    const hit2 = rng() > 0.6 ? 2 : 0;
    daLines.push(`DA:${l},${hit1}`, `DA:${l},${hit2}`);
    if (hit1 > 0 || hit2 > 0) expectedHit += 1;
  }
  return { raw: [`TN:suite_${i}`, `SF:./src/file_${i}.ts`, ...daLines, "end_of_record", ""].join("\n"), expectedHit, lineCount };
}

function checkLcovHealth(rng: () => number): void {
  for (let i = 0; i < 40; i += 1) {
    const { raw, expectedHit, lineCount } = buildLcovCase(rng, i);
    const parsed = readHealthReport("lcov", withEolAndBom(rng, raw));
    assert.equal(parsed.format, "lcov");
    if (parsed.format !== "lcov") throw new Error("unreachable");
    assert.equal(parsed.numerator, expectedHit);
    assert.equal(parsed.denominator, lineCount);
    assert.deepEqual(parsed.missingMetadata, ["coverage.complete", "scope_digest"]);
  }
  for (const badLcov of [
    "",
    "  \r\n  ",
    "DA:1,1\nend_of_record\n",
    "SF:../outside.ts\nDA:1,1\nend_of_record\n",
    "SF:src/a.ts\nDA:0,1\nend_of_record\n",
    "SF:src/a.ts\nDA:1,-2\nend_of_record\n",
    `SF:src/a.ts\n${Array.from({ length: 20_001 }, (_, idx) => `DA:${idx + 1},1`).join("\n")}\nend_of_record\n`,
  ]) {
    assertMalformedHealth("lcov", withEolAndBom(rng, badLcov));
  }
}

test("property: health report parsers (tenet-health-json, sarif, lcov) handle seeded CRLF, BOM, malformed, and size-limit inputs", () => {
  const rng = makeRng(20261216);
  const oversized = new Uint8Array(52_428_801);
  for (const format of ["tenet-health-json", "sarif", "lcov"] as const) {
    assertMalformedHealth(format, oversized);
  }
  checkNativeHealth(rng);
  checkSarifHealth(rng);
  checkLcovHealth(rng);
});

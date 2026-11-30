import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repository = fileURLToPath(new URL("../../../", import.meta.url));
export const eventCases = process.env.TENET_EVENTS_CASES_DIR ?? path.join(repository, "pkg/conformance/events");
const temp = path.join(repository, ".test-tmp");
mkdirSync(temp, { recursive: true });
const scratch = mkdtempSync(path.join(temp, "cp0007-"));
const dist = path.join(scratch, "runtime");
after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
cpSync(path.join(repository, "kit", "schemas"), path.join(scratch, "kit", "schemas"), { recursive: true });
cpSync(path.join(repository, "package.json"), path.join(scratch, "package.json"));

const compiled = spawnSync(process.execPath, [
  "node_modules/typescript/bin/tsc", "--target", "ES2023", "--module", "NodeNext",
  "--moduleResolution", "NodeNext", "--strict", "--noUncheckedIndexedAccess", "--exactOptionalPropertyTypes",
  "--verbatimModuleSyntax", "--skipLibCheck", "--outDir", dist, "--rootDir", "src",
  "src/kernel/aliases.ts", "src/kernel/events.ts", "src/kernel/leases.ts",
  "src/kernel/reduce.ts", "src/kernel/subjects.ts", "src/verify/forge.ts", "src/verify/records.ts",
], { cwd: repository, encoding: "utf8" });
if (compiled.status !== 0) throw new Error(compiled.stderr || compiled.stdout);

export function built(name: string): string {
  return pathToFileURL(path.join(dist, name)).href;
}

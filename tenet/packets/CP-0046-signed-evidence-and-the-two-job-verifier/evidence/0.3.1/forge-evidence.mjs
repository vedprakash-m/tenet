import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

export function options(extra, usage) {
  const { values } = parseArgs({
    options: {
      repo: { type: "string" },
      output: { type: "string" },
      "dry-run": { type: "boolean" },
      ...Object.fromEntries(extra.map((name) => [name, { type: "string" }])),
    },
  });
  if (values["dry-run"]) {
    console.log(usage);
    console.log("DRY RUN: no GitHub request or evidence write.");
    process.exit(0);
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(values.repo ?? "")) {
    throw new Error("Supply the Owner-authorized synthetic sandbox as --repo owner/name.");
  }
  if (!values.output) throw new Error("Supply a new path with --output.");
  return values;
}

export function positiveInteger(value, name) {
  if (!/^[1-9]\d*$/.test(value ?? "")) throw new Error(`Invalid --${name}.`);
  return value;
}

export function github(args) {
  return JSON.parse(execFileSync("gh", args, {
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  }));
}

export function api(path, query) {
  return github(["api", path, ...(query ? ["--jq", query] : [])]);
}

export async function save(file, evidence) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(evidence, null, 2) + "\n", { flag: "wx" });
  console.log(file);
}

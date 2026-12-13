import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  sandbox: { type: "string" }, version: { type: "string" }, "health-base": { type: "string" },
  "kit-base": { type: "string" }, execute: { type: "boolean", default: false },
} });
const { sandbox: cwd, version, execute } = values;
if (!cwd || !/^0\.3\.0(?:-rc\.[1-9][0-9]*)?$/.test(version ?? "") ||
    !values["health-base"] || !values["kit-base"]) {
  throw new Error("usage: node rerun-release-sandbox.mjs --sandbox <cwd> --version <version> --health-base <branch> --kit-base <branch> [--execute]");
}
const repo = "vedprakash-m/tenet-sandbox";
const run = (bin, args, options = {}) => execFileSync(bin, args, { cwd, encoding: "utf8", ...options }).trim();
const git = (...args) => run("git", args);
const gh = (...args) => run("gh", args);
const remote = git("remote", "get-url", "origin");
if (!/^(?:https:\/\/github\.com\/|git@github\.com:)vedprakash-m\/tenet-sandbox(?:\.git)?$/i.test(remote)) {
  throw new Error("expected the Tenet sandbox origin");
}

const sourceBases = {
  main: "f58f6cee1aabe08e54d1f2b529b2daf8f621c18a",
  health: "d84242a9a23f044d6e8cdf49c309ef59bfb23043",
  kit: "bcd389f792888897daf21ee3d290f0b970352a89",
};
// rc.3 fixture PR, exact fixture revision, scoped base, and branch suffix.
const fixtures = [
  [40, "e1b907ce5127b10d5ea56c999c902f4c8a37fea4", "main", "control"],
  [44, "030067764eb11f796ad0d44c2485fbfba9b3c29e", "main", "no-acceptance"],
  [45, "603e02c7c1f325cac9dc6fdeb5155cef27b80e69", "main", "malformed-acceptance"],
  [46, "0f92ba094718787da0c9f10818063e606f451eb5", "main", "missing-report"],
  [48, "5d46b3f8260e8acb48812ed262a9f7aee3fa1ede", "main", "malformed-report"],
  [49, "de664381e2731b383eae195547d4dbfaff4010f0", "main", "zero-cases"],
  [50, "1bcdf1cb715533ab4a1cb3e256ab21712ce9e6a5", "main", "skipped"],
  [51, "c07c613292ce4484bd5d2ee9f36ec86f012ff70f", "main", "coverage"],
  [52, "fef8a7aba8a80a9f4b23ef3772faded1b406b4da", "main", "exit-after-pass"],
  [54, "6fbea55f0edcced417f71c32220b4976b7cdd49a", "main", "unavailable-bundle"],
  [55, "91c28bea04cea9cd4b86ff02e97f2b114be4b0a4", "main", "refused-bundle"],
  [56, "0cf87368c604c14920323e4176b0559c95336ae2", "main", "unsigned-and-store-refusal"],
  [47, "843ff1cbaab5b275779b6e63b87ceb1fee210d2f", "main", "retention"],
  [43, "937c29a67603dbf99e3eeea19fbacb1742990017", "kit", "kit-load"],
  [53, "df494c9734c253108f82d8d0b9b4e123d53a1a24", "main", "enforced-rule"],
  [39, "06906fa805f9cb360c20e9ce97c93344d6b71acf", "main", "timeout"],
  [41, "04268c703566403be17ef2fd9725de551dc58bb2", "main", "stale-and-decision"],
  [42, "52eae1c106c078c625213145224cd22c8eb3e782", "health", "optional-health"],
];
const bases = { main: "main", health: values["health-base"], kit: values["kit-base"] };
if (new Set(Object.values(bases)).size !== 3) throw new Error("use distinct default, health, and kit fixture bases");
const pins = {};
for (const [scope, branch] of Object.entries(bases)) {
  git("check-ref-format", `refs/heads/${branch}`);
  const tracking = `refs/remotes/origin/${branch}`;
  git("fetch", "--no-tags", "origin", `refs/heads/${branch}:${tracking}`);
  const revision = git("rev-parse", tracking);
  const lock = JSON.parse(git("show", `${revision}:tenet.lock`));
  if (lock.package !== "@vedprakash-m/tenet" || lock.version !== version || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(lock.integrity)) {
    throw new Error(`${branch} must pin the published ${version} package and integrity`);
  }
  if (scope === "main") pins.integrity = lock.integrity;
  else if (lock.integrity !== pins.integrity) throw new Error(`${branch} must use the default-base tarball integrity`);
  if (scope === "kit" && lock.kit_sha256 !== "0".repeat(64)) throw new Error(`${branch} must have the isolated bad kit digest`);
  git("fetch", "--no-tags", "origin", sourceBases[scope]);
  git("diff", "--exit-code", sourceBases[scope], revision, "--", "tenet.yaml");
  pins[scope] = revision;
}

const stamp = new Date().toISOString().replace(/[^0-9]/g, "");
const plans = fixtures.map(([pr, source, scope, label]) => {
  git("fetch", "--no-tags", "origin", source);
  const files = git("diff", "--name-only", sourceBases[scope], source).split("\n");
  if (!files.length || files.some((file) => !/^(?:test\/[\w.-]+|vitest\.config\.mjs|CODEOWNERS|\.github\/(?:workflows|probes)\/[\w.-]+)$/.test(file))) {
    throw new Error(`fixture #${pr} changes an unexpected path`);
  }
  return { pr, source, scope, label, files, branch: `gpt/cp0046-proof-${version}-${stamp}-${label}` };
});
for (const { pr, scope, label } of plans) console.log(`#${pr} ${label} → ${bases[scope]} at ${pins[scope]}`);
if (!execute) process.exit(0);

const directory = mkdtempSync(path.join(os.tmpdir(), "tenet-release-proof-"));
try {
  const env = { ...process.env, GIT_INDEX_FILE: path.join(directory, "index") };
  const index = (...args) => run("git", args, { env });
  const commit = (tree, parent, title) => git(
    "-c", "user.name=Ved Mishra", "-c", "user.email=vedprakash.m@me.com",
    "commit-tree", tree, "-p", parent, "-m", title,
  );
  for (const { pr, source, scope, label, files, branch } of plans) {
    const base = pins[scope];
    index("read-tree", base);
    for (const file of files) {
      const entry = /^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/.exec(git("ls-tree", source, "--", file));
      if (!entry || entry[3] !== file) throw new Error(`unexpected fixture entry: ${file}`);
      let blob = entry[2];
      if (file.endsWith(".yml") && (pr === 41 || pr === 56)) {
        const originalBranch = pr === 41 ? "gpt/ci10-rc3-stale" : "gpt/ci10-rc3-unsigned-replay";
        const original = execFileSync("git", ["show", `${source}:${file}`], { cwd, encoding: "utf8" });
        if (!original.includes(originalBranch)) throw new Error(`missing fixture branch guard: ${file}`);
        const text = original.replaceAll(originalBranch, branch).replaceAll("0.3.0-rc.3", version);
        blob = run("git", ["hash-object", "-w", "--stdin"], { input: text });
      }
      index("update-index", "--add", "--cacheinfo", `${entry[1]},${blob},${file}`);
    }
    const tree = index("write-tree");
    const head = commit(tree, base, `Replay ${label} on published Tenet ${version}`);
    const original = JSON.parse(gh("api", `repos/${repo}/pulls/${pr}`));
    if (typeof original.body !== "string") throw new Error(`missing acceptance block source for #${pr}`);
    git("push", "origin", `${head}:refs/heads/${branch}`);
    const url = run("gh", ["pr", "create", "--repo", repo, "--base", bases[scope], "--head", branch,
      "--draft", "--title", `${version} sandbox proof: ${label}`, "--body-file", "-"], { input: original.body });
    console.log(`${head} ${url}`);
    if (pr === 41) {
      const moved = commit(tree, head, "Deliver the prior PR head for the stale and decision replays");
      git("push", "origin", `${moved}:refs/heads/${branch}`);
      console.log(`${moved} ${url} synchronize head`);
    }
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}

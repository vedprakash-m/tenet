import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { PassThrough } from "node:stream";
import { run } from "../../dist/cli.js";
import { init } from "../../dist/install/init.js";
import { sha256Bytes } from "../../dist/install/manifest.js";
import { remove } from "../../dist/install/remove.js";
import { upgrade } from "../../dist/install/upgrade.js";
import type { InstallManifest } from "../../dist/install/types.js";
import { packageVersion } from "../helpers/packageVersion.ts";
import { cleanupTestRoot, tmpRepo } from "../helpers/tmpRepo.ts";

test.after(async () => {
  await cleanupTestRoot();
});

type OriginVersion = "0.2.0" | "0.3.0" | "self";
type Ending = "lf" | "crlf" | "mixed";
type Mode = "created" | "preexisting";

function gitAsync(args: string[], cwd: string): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd, shell: false, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => resolve({ status: code ?? -1, stdout, stderr }));
  });
}

function eolPayload(ending: Ending, lines: string[]): string {
  if (ending === "lf") return `${lines.join("\n")}\n`;
  if (ending === "crlf") return `${lines.join("\r\n")}\r\n`;
  return lines.map((line, index) => `${line}${index % 2 === 0 ? "\r\n" : "\n"}`).join("");
}

async function snapshotFiles(root: string): Promise<Map<string, Buffer>> {
  const map = new Map<string, Buffer>();
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replaceAll("\\", "/");
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        map.set(rel, await readFile(full));
      }
    }
  };
  await walk(root);
  return map;
}

function treeDiffs(before: Map<string, Buffer>, after: Map<string, Buffer>): string[] {
  const changes: string[] = [];
  for (const [key, value] of before) {
    const next = after.get(key);
    if (!next) changes.push(`deleted:${key}`);
    else if (!value.equals(next)) changes.push(`modified:${key}`);
  }
  for (const key of after.keys()) {
    if (!before.has(key)) changes.push(`added:${key}`);
  }
  return changes;
}

async function simulateLegacyInstall(cwd: string, version: "0.2.0" | "0.3.0"): Promise<void> {
  const blockFiles = [".gitattributes", ".gitignore", "AGENTS.md"] as const;
  for (const rel of blockFiles) {
    const filePath = path.join(cwd, rel);
    let content = await readFile(filePath, "utf8");
    if (rel === ".gitattributes") {
      // Older 0.2.0/0.3.0 installs omitted tenet/packets/** and pinned .gitignore/.gitattributes/AGENTS.md even when CRLF.
      content = content.replace(/^tenet\/packets\/\*\* text eol=lf\r?\n/m, "");
      for (const pinned of [".gitattributes", ".gitignore", "AGENTS.md"]) {
        if (!new RegExp(`^${pinned.replace(".", "\\.")} text eol=lf$`, "m").test(content)) {
          content = content.replace(
            /# tenet:end/,
            `${pinned} text eol=lf\n# tenet:end`,
          );
        }
      }
    }
    content = content
      .replaceAll(`# tenet:begin v${packageVersion}`, `# tenet:begin v${version}`)
      .replaceAll(`<!-- tenet:begin v${packageVersion} -->`, `<!-- tenet:begin v${version} -->`)
      .replace(
        /(# tenet:begin [\s\S]*?# tenet:end|<!-- tenet:begin [\s\S]*?<!-- tenet:end -->)\r?\n?/,
        (match) => `${match.replaceAll("\r\n", "\n").replace(/\n+$/, "")}\n`,
      );
    await writeFile(filePath, content, "utf8");
  }

  const lockPath = path.join(cwd, "tenet.lock");
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as Record<string, unknown>;
  lock.version = version;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

  const manifestPath = path.join(cwd, ".tenet", "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as InstallManifest;
  manifest.version = version;
  for (const item of manifest.created) {
    const full = path.join(cwd, item.path);
    if (existsSync(full)) item.sha256 = sha256Bytes(await readFile(full));
  }
  for (const block of manifest.blocks) {
    block.marker = block.kind === "markdown"
      ? `<!-- tenet:begin v${version} -->`
      : `# tenet:begin v${version}`;
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function assertUserBytesPreserved(
  cwd: string,
  relPath: string,
  expectedChunks: string[],
): Promise<void> {
  const text = await readFile(path.join(cwd, relPath), "utf8");
  const normalized = text.replaceAll("\r\n", "\n");
  for (const chunk of expectedChunks) {
    assert.ok(
      normalized.includes(chunk.replaceAll("\r\n", "\n")),
      `${relPath} lost user content ${JSON.stringify(chunk)}`,
    );
    assert.ok(
      text.includes(chunk),
      `${relPath} changed user line-ending bytes for ${JSON.stringify(chunk)}`,
    );
  }
}

const origins: OriginVersion[] = ["0.2.0", "0.3.0", "self"];
const endings: Ending[] = ["lf", "crlf", "mixed"];
const autocrlfs = ["true", "false"] as const;
const modes: Mode[] = ["created", "preexisting"];

test("36-case upgrade and remove matrix passes under core.safecrlf=true", { concurrency: 4 }, async (t) => {
  const cases: Array<{ from: OriginVersion; ending: Ending; autocrlf: "true" | "false"; mode: Mode }> = [];
  for (const from of origins) {
    for (const ending of endings) {
      for (const autocrlf of autocrlfs) {
        for (const mode of modes) {
          cases.push({ from, ending, autocrlf, mode });
        }
      }
    }
  }

  await Promise.all(
    cases.map(({ from, ending, autocrlf, mode }) =>
      t.test(`${from}|${ending}|autocrlf=${autocrlf}|${mode}`, async () => {
        const repo = await tmpRepo(`mtx-${from}-${ending}-${autocrlf}-${mode}`);
        try {
          const preFiles: Record<string, string[]> = {
            ".gitignore": ["node_modules/", "dist-user/"],
            ".gitattributes": ["*.bin binary", "*.png binary"],
            "AGENTS.md": ["# Team Agents", "Follow local style rules."],
          };
          const expectedUserChunks: Record<string, string[]> = {
            ".gitignore": [],
            ".gitattributes": [],
            "AGENTS.md": [],
          };

          await repo.write("README.md", autocrlf === "true" ? "# Test Repo\r\n" : "# Test Repo\n");
          if (mode === "preexisting") {
            for (const [rel, lines] of Object.entries(preFiles)) {
              const payload = eolPayload(ending, lines);
              await repo.write(rel, payload);
              expectedUserChunks[rel]?.push(payload);
            }
          }
          repo.git(["add", "-A"]);
          repo.git(["commit", "-qm", "initial"]);
          repo.git(["config", "core.autocrlf", autocrlf]);

          await init({ cwd: repo.path, yes: true, offline: true });
          if (from !== "self") {
            await simulateLegacyInstall(repo.path, from);
          }

          if (from === "self") {
            const postInitAdd = await gitAsync(["-c", "core.safecrlf=true", "add", "-A"], repo.path);
            assert.equal(postInitAdd.status, 0, postInitAdd.stderr || postInitAdd.stdout);
            await gitAsync(["commit", "-qm", "after-init"], repo.path);
          } else {
            const tryAdd = await gitAsync(["-c", "core.safecrlf=true", "add", "-A"], repo.path);
            if (tryAdd.status === 0) {
              await gitAsync(["commit", "-qm", "after-init"], repo.path);
            } else {
              await gitAsync(["reset", "-q"], repo.path);
            }
          }

          if (mode === "preexisting") {
            for (const rel of Object.keys(preFiles)) {
              await assertUserBytesPreserved(repo.path, rel, expectedUserChunks[rel] ?? []);
            }
          }

          const editLines: Record<string, string[]> = {
            ".gitignore": ["# user-edit-gitignore", "custom-temp/"],
            ".gitattributes": ["# user-edit-gitattributes", "*.jpg binary"],
            "AGENTS.md": ["## User Added Section", "Keep my custom bytes."],
          };
          if (mode === "created" && existsSync(path.join(repo.path, "tenet", "intent.md"))) {
            editLines["tenet/intent.md"] = ["<!-- user-edit-intent -->", "User kept line in intent."];
            expectedUserChunks["tenet/intent.md"] = [];
          }

          const editEnding: Ending = mode === "created" && ending === "mixed" && autocrlf === "true"
            ? "crlf"
            : ending;

          for (const [rel, lines] of Object.entries(editLines)) {
            const filePath = path.join(repo.path, rel);
            const current = await readFile(filePath, "utf8");
            const addition = eolPayload(editEnding, lines);
            const sep = current.endsWith("\n") ? "" : editEnding === "crlf" ? "\r\n" : "\n";
            await writeFile(filePath, `${current}${sep}${addition}`, "utf8");
            expectedUserChunks[rel]?.push(addition);
          }

          await upgrade({ cwd: repo.path, offline: true });
          const postUp1Add = await gitAsync(["-c", "core.safecrlf=true", "add", "-A"], repo.path);
          assert.equal(postUp1Add.status, 0, postUp1Add.stderr || postUp1Add.stdout);
          for (const rel of Object.keys(editLines)) {
            await assertUserBytesPreserved(repo.path, rel, expectedUserChunks[rel] ?? []);
          }
          await gitAsync(["commit", "-qm", "after-upgrade1"], repo.path);

          const beforeSecond = await snapshotFiles(repo.path);
          const second = await upgrade({ cwd: repo.path, offline: true });
          const afterSecond = await snapshotFiles(repo.path);
          assert.deepEqual(second.changed, []);
          assert.deepEqual(treeDiffs(beforeSecond, afterSecond), []);

          const removeResult = await remove({ cwd: repo.path, yes: true });
          const needsRenormalize = autocrlf === "true" && ending === "lf";
          if (needsRenormalize) {
            assert.match(removeResult.reminder ?? "", /git add --renormalize \./);
            assert.doesNotMatch(removeResult.reminder ?? "", /\.tenet\/manifest\.json/);
            const deleted = await gitAsync(["ls-files", "--deleted"], repo.path);
            assert.equal(deleted.status, 0, deleted.stderr);
            const deletedPaths = deleted.stdout.split(/\r?\n/).filter(Boolean);
            if (deletedPaths.length > 0) {
              const rmResult = await gitAsync(["rm", "-q", "--cached", "--", ...deletedPaths], repo.path);
              assert.equal(rmResult.status, 0, rmResult.stderr || rmResult.stdout);
            }
          }
          const postRemoveAdd = await gitAsync(
            needsRenormalize
              ? ["-c", "core.safecrlf=true", "add", "--renormalize", "."]
              : ["-c", "core.safecrlf=true", "add", "-A"],
            repo.path,
          );
          assert.equal(postRemoveAdd.status, 0, postRemoveAdd.stderr || postRemoveAdd.stdout);

          for (const rel of Object.keys(editLines)) {
            await assertUserBytesPreserved(repo.path, rel, expectedUserChunks[rel] ?? []);
            if (rel !== "tenet/intent.md") {
              const removedText = await readFile(path.join(repo.path, rel), "utf8");
              assert.doesNotMatch(removedText, /tenet:begin/);
            }
          }
        } finally {
          await repo.cleanup();
        }
      }),
    ),
  );
});

test("remove prints git add --renormalize advice without rewriting user LF files", async (t) => {
  const repo = await tmpRepo("mtx-cli-renormalize-advice");
  t.after(repo.cleanup);
  const originalGitignore = "node_modules/\n*.log\n";
  await repo.write(".gitignore", originalGitignore);
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "initial"]);
  repo.git(["config", "core.autocrlf", "true"]);

  await init({ cwd: repo.path, yes: true, offline: true });
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let outText = "";
  stdout.on("data", (chunk: Buffer) => {
    outText += chunk.toString("utf8");
  });
  const code = await run(["remove", "--yes", "--cwd", repo.path], {
    stdout,
    stderr,
  });
  assert.equal(code, 0);
  assert.match(outText, /git add --renormalize \./);
  assert.match(outText, /\.gitignore/);
  assert.equal(await readFile(path.join(repo.path, ".gitignore"), "utf8"), originalGitignore);
  const staged = await gitAsync(["-c", "core.safecrlf=true", "add", "--renormalize", "."], repo.path);
  assert.equal(staged.status, 0, staged.stderr || staged.stdout);
});

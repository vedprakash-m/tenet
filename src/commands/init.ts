import { commandHelp } from "../core/cli-help.js";
import { createInterface } from "node:readline";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseDocument } from "yaml";
import { renderMcpValue } from "../bindings/agents-md.js";
import type { CommandContext, CommandSpec } from "../core/commands.js";
import { message } from "../core/messages.js";
import { errorFinding, fail, version, type Finding } from "../core/output.js";
import { localProfileRoot, localProfileRoots } from "../install/environment.js";
import { init as runInit } from "../install/init.js";
import { preflight as runPreflight, preflightInitIntegrity } from "../install/preflight.js";
import { localIntegrityWarning, releaseIntegrity, type ReleaseIntegrity } from "../install/integrity.js";
import { decodeJson, manifestJson, pointerValue } from "../install/manifest.js";
import { managedLocalManifest, planWriteSet, validateLocalPath } from "../install/writes.js";
import type {
  InitOptions,
  InitResult,
  PlannedLocalKey,
  PreflightAnswers,
  PreflightPrompt,
  PreflightResult,
  ProjectKind,
  SelectableHost,
} from "../install/types.js";

type InitDependencies = {
  init?: typeof runInit;
  preflight?: typeof runPreflight;
  integrity?: typeof preflightInitIntegrity;
  terminal?: boolean;
};

function diagnostic(command: string, detail: string): Finding {
  const words = message(`TN-USAGE-${command.toUpperCase()}`, { command, detail });
  return fail(`TN-USAGE-${command.toUpperCase()}`, words.message, words.fix);
}

function handled(error: unknown): Finding {
  const found = errorFinding(error);
  if (found) return found;
  if (error && typeof error === "object" && "finding" in error) {
    const partial = (error as { finding?: { code?: string; file?: string | null } }).finding;
    if (partial?.code) {
      const filename = partial.file ?? (error instanceof Error
        ? error.message.split(": ").at(-1) ?? "."
        : ".");
      try {
        const words = message(partial.code, { path: filename });
        return { ...fail(partial.code, words.message, words.fix), file: partial.file ?? null };
      } catch {
        if (error instanceof Error) {
          return fail(partial.code, error.message, `Review ${filename} and retry.`);
        }
      }
    }
  }
  const detail = error instanceof Error ? error.message : String(error);
  const words = message("TN-INTERNAL", { detail });
  return fail("TN-INTERNAL", words.message, words.fix);
}

function isTty(context: CommandContext, injected: boolean | undefined): boolean {
  return injected ?? ("isTTY" in context.stdin && context.stdin.isTTY === true);
}

function noTty(): Finding {
  const words = message("TN-INIT-NO-TTY");
  return fail("TN-INIT-NO-TTY", words.message, words.fix);
}

function answerBoolean(answer: string, fallback: boolean): boolean {
  const normalized = answer.trim().toLowerCase();
  if (normalized === "") return fallback;
  return ["y", "yes"].includes(normalized);
}

// A GitHub login: letters, digits and single hyphens; managed accounts add one "_<short code>".
function githubLogin(answer: string): string | null {
  const login = answer.replace(/^@/, "");
  return login.length <= 39 && /^[a-z\d]+(?:-[a-z\d]+)*(?:_[a-z\d]+)?$/i.test(login) ? login : null;
}

function promptLabel(prompt: PreflightPrompt): string {
  if (prompt.key === "reporterEdit") return `${prompt.question} [y/N] `;
  if (prompt.key === "localHosts") return `${prompt.question} [y/N] `;
  return `${prompt.question} `;
}

function pathPurpose(itemPath: string, pointer?: string): string {
  if (itemPath === "tenet.yaml") return "project policy and checks";
  if (itemPath === "tenet.lock") return "pinned Tenet version and kit integrity";
  if (itemPath === ".tenet/manifest.json") return "record of managed setup";
  if (itemPath === ".tenet/manifest.local.json") return "record of managed local host settings";
  if (itemPath === "tenet/intent.md") return "starter specification draft";
  if (itemPath === "AGENTS.md") return "Tenet workflow and review rules for agents";
  if (itemPath === "CLAUDE.md") return "points Claude Code to AGENTS.md";
  if (itemPath === ".github/copilot-instructions.md") return "points GitHub Copilot to AGENTS.md";
  if (itemPath === ".gitignore") return "ignores Tenet's local generated state";
  if (itemPath === ".gitattributes") return "keeps Tenet-managed text files stable";
  if (itemPath.toLowerCase() === ".github/pull_request_template.md") {
    return "adds the Tenet acceptance template";
  }
  if (itemPath === ".github/workflows/tenet.yml") return "records Tenet proof from the default branch";
  if (itemPath === ".github/workflows/tenet-tests.yml") return "runs the configured tests for Tenet";
  if (itemPath === ".github/workflows/tenet-decision-capture.yml") return "captures Owner decisions from pull request comments";
  if (itemPath.startsWith(".github/workflows/")) return "adds the Tenet step to the existing test workflow";
  if (itemPath.startsWith(".claude/skills/")) return "Claude Code skill";
  if (itemPath.startsWith(".agents/skills/")) return "portable agent skill";
  if (itemPath.startsWith(".tenet/kit/")) return "vendors the pinned Tenet kit";
  if (itemPath === ".mcp.json" || itemPath.endsWith("/mcp.json")) {
    return `registers the Tenet MCP server${pointer ? ` at ${pointer}` : ""}`;
  }
  return "Tenet-managed setup file";
}

function planRows(
  paths: Array<{ path: string; pointer?: string }>,
): string[] {
  const unique = new Map(paths.map((item) => {
    const displayed = `${item.path}${item.pointer ?? ""}`;
    return [displayed, `- ${displayed} — ${pathPurpose(item.path, item.pointer)}`];
  }));
  return [...unique.values()];
}

function localKeyId(key: Pick<PlannedLocalKey, "path" | "pointer">): string {
  return `local:${path.resolve(key.path).replaceAll("\\", "/")}:${key.pointer}`;
}

async function unchangedLocalKeys(
  result: PreflightResult,
  packageName: string,
  roots: Partial<Record<string, string>>,
  fallbackRoot: string | undefined,
): Promise<Set<string>> {
  const candidates = new Map<string, PlannedLocalKey>();
  for (const key of [
    ...(result.plan?.local_keys ?? []),
    ...result.prompts.flatMap((prompt) => prompt.local_keys ?? []),
  ]) {
    candidates.set(localKeyId(key), key);
  }
  const unchanged = new Set<string>();
  const installed = renderMcpValue(version, packageName, true);
  for (const [id, key] of candidates) {
    const root = roots[key.host] ?? fallbackRoot;
    if (!root || !existsSync(root)) continue;
    let text: string;
    try {
      text = await readFile(await validateLocalPath(key.path, root), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    let current: unknown;
    try {
      current = pointerValue(decodeJson(text), key.pointer);
    } catch (error) {
      // Keep an unreadable candidate visible until the user authorizes editing it.
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (isDeepStrictEqual(current, installed)) unchanged.add(id);
  }
  return unchanged;
}

async function unchangedPlanPaths(
  result: PreflightResult,
  options: InitOptions,
): Promise<Set<string> | undefined> {
  if (!result.plan) return undefined;
  const cwd = path.resolve(options.cwd ?? process.cwd());
  if (!existsSync(path.join(cwd, ".tenet", "manifest.json"))) return undefined;
  let lock: unknown;
  try {
    const document = parseDocument(await readFile(path.join(cwd, "tenet.lock"), "utf8"), { uniqueKeys: true });
    if (document.errors.length === 0) lock = document.toJS({ maxAliasCount: 100 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const data = lock && typeof lock === "object" && !Array.isArray(lock)
    ? lock as Record<string, unknown>
    : {};
  const priorLocal = await managedLocalManifest(cwd);
  const roots = { ...localProfileRoots(options.environment), ...priorLocal?.profile_roots };
  const unchanged = await unchangedLocalKeys(
    result,
    typeof data.package === "string" ? data.package : "@vedprakash-m/tenet",
    roots,
    localProfileRoot(options.environment),
  );
  if (data.version !== version || typeof data.package !== "string" || typeof data.integrity !== "string") return unchanged.size > 0 ? unchanged : undefined;
  const local = data["x-integrity-source"] === "local";
  if (local && options.offline !== true) return unchanged.size > 0 ? unchanged : undefined;
  if (!local && options.offline === true) return unchanged.size > 0 ? unchanged : undefined;
  const preparedIntegrity: ReleaseIntegrity = {
    package: data.package, version, integrity: data.integrity,
    ...(local ? { warning: localIntegrityWarning(data.package, version, true) } : {}),
  };
  try {
    const planned = await planWriteSet(result, { ...options, command: "init", preparedIntegrity });
    for (const write of planned.writes) {
      if (write.kind !== "local_key" && write.before_sha256 === write.after_sha256) {
        unchanged.add(`${write.path}${write.pointer ?? ""}`);
      }
    }
    if (await readFile(path.join(cwd, ".tenet", "manifest.json"), "utf8") === manifestJson(planned.manifest)) {
      unchanged.add(".tenet/manifest.json");
    }
    return unchanged;
  } catch (error) {
    if ((error as { code?: string }).code === "TN-INIT-EXISTS") return unchanged.size > 0 ? unchanged : undefined;
    throw error;
  }
}

function preflightText(result: PreflightResult, unchanged?: Set<string>): string {
  const plan = result.plan;
  const facts = result.facts;
  if (!plan) return "";
  const forge = facts.repository.forge === "github"
    ? "GitHub"
    : facts.repository.forge === "other"
      ? "non-GitHub forge"
      : "local repository";
  const host = facts.repository.forge === "github" ? forge : facts.repository.forge;
  const runner = facts.runner ? `${facts.runner.kind} (${facts.runner.command})` : "no test runner";
  const create: Array<{ path: string }> = [];
  const edit: Array<{ path: string; pointer?: string }> = [];
  const plannedPaths: Array<{ path: string; pointer?: string }> = [
    ...plan.created.map((itemPath) => ({ path: itemPath })),
    ...plan.blocks.map((block) => ({ path: block.path })),
    ...plan.keys,
  ];
  for (const item of plannedPaths) {
    if (unchanged?.has(`${item.path}${item.pointer ?? ""}`)) continue;
    if (existsSync(path.resolve(result.facts.repository.cwd, item.path))) edit.push(item);
    else create.push(item);
  }
  const createRows = planRows(create);
  const editRows = planRows(edit);
  const localKeys = plan.local_keys.filter((key) => !unchanged?.has(localKeyId(key)));
  const lines = [
    `Found: ${host} · ${runner} · ${plan.hosts.map(({ id, capability }) => `${id} (${capability})`).join(", ")}`,
    ...(plan.hosts.every(({ id }) => id === "agents")
      ? ["No agent host found; skills are in .agents/skills/. Rerun with `--host claude` to set up Claude Code. `tenet build --target claude-code` then adds its agents, skills and protected-file hook."]
      : []),
    "Will create:",
    ...(createRows.length > 0 ? createRows : ["- none"]),
    "Will edit:",
    ...(editRows.length > 0 ? editRows : ["- none"]),
    ...(localKeys.length > 0 ? [
      "Will edit locally (outside repository):",
      ...localKeys.map(({ host, path: itemPath, pointer }) =>
        `- ${host}: ${itemPath}${pointer} — registers the Tenet MCP server locally for ${host}`),
    ] : []),
    `Level: observe (nothing blocks) · CI: ${plan.ci_mode} (${plan.ci_reason})`,
    "Will never read: .env*, credentials, vendor/",
  ];
  return lines.join("\n");
}

const noApprover = "No GitHub account can answer approval requests yet. Add `forge_accounts: [<your account>]` to your entry under owners in tenet.yaml.";

function successText(value: InitResult, offline: boolean, hasTestCheck: boolean, hasCommit: boolean, needsApprover: boolean): string {
  if (value.cancelled) return "Cancelled. No files were changed.";
  const count = value.wrote.created.length + value.wrote.blocks.length +
    value.wrote.keys.length + value.wrote.local_keys.length;
  const findings = value.findings.length
    ? `First findings: ${value.findings.map(({ message }) => message).join(" · ")}`
    : "First findings: none";
  const next = hasCommit
    ? "Next: tenet onboard drafts your specifications."
    : "Next: commit your setup files, then run tenet onboard to draft your specifications.";
  if (offline && value.findings.some(({ kind }) => kind === "local-integrity")) {
    const otherFindings = value.findings.filter(({ kind }) => kind !== "local-integrity");
    return [
      `Set up Tenet${count === 0 ? " (already current)" : ""}.`,
      "Recorded local package integrity (offline). Run `tenet upgrade` once you're online so CI can verify it.",
      ...(otherFindings.length > 0
        ? [`First findings: ${otherFindings.map(({ message }) => message).join(" · ")}`]
        : []),
      ...(!hasTestCheck ? ["No test check configured. Add checks.test in tenet.yaml (see docs/getting-started.md#configure-your-tests)."] : []),
      ...(needsApprover ? [noApprover] : []),
      next,
    ].join("\n");
  }
  return [
    `Set up Tenet${count === 0 ? " (already current)" : ""}.`,
    findings,
    ...(!hasTestCheck ? ["No test check configured. Add checks.test in tenet.yaml (see docs/getting-started.md#configure-your-tests)."] : []),
    ...(needsApprover ? [noApprover] : []),
    next,
  ].join("\n");
}

export function makeInitCommand(dependencies: InitDependencies = {}): CommandSpec {
  const inspect = dependencies.preflight ?? runPreflight;
  const install = dependencies.init ?? runInit;
  const inspectIntegrity = dependencies.integrity ?? preflightInitIntegrity;
  return {
    ...commandHelp.init,
    async run(context) {
      if (context.args.length > 0) {
        return {
          findings: [diagnostic("init", `unexpected positional arguments: ${context.args.join(", ")}`)],
        };
      }
      const yes = context.options["--yes"] === true;
      if (!yes && !isTty(context, dependencies.terminal)) {
        return { findings: [noTty()] };
      }

      let lines: ReturnType<typeof createInterface> | undefined;
      try {
        const rawHosts = context.options["--host"];
        const selectedHosts = rawHosts === undefined
          ? []
          : (Array.isArray(rawHosts) ? rawHosts : [rawHosts]);
        const allowedHosts: SelectableHost[] = ["claude", "cursor", "copilot", "vscode"];
        const invalidHost = selectedHosts.find((host) =>
          typeof host !== "string" || !allowedHosts.includes(host as SelectableHost)
        );
        if (invalidHost !== undefined) {
          return {
            findings: [diagnostic(
              "init",
              `unknown host: ${String(invalidHost)} (choose claude, cursor, copilot or vscode)`,
            )],
          };
        }
        const hosts = [...new Set(selectedHosts as SelectableHost[])];
        const options: InitOptions = {
          cwd: context.cwd,
          yes,
          ...(hosts.length > 0 ? { hosts } : {}),
          localHosts: context.options["--local-hosts"] === true,
          offline: context.offline,
          vendor: context.options["--vendor"] === true,
          force: context.options["--force"] === true,
        };
        let prepared = await inspect(options);
        if (prepared.diagnostics.length > 0) return { findings: prepared.diagnostics };
        const answers: PreflightAnswers = {};
        // An existing policy already says who the owners are, so only a first setup asks.
        const asksApprover = prepared.facts.repository.forge === "github" &&
          !existsSync(path.join(context.cwd, "tenet.yaml"));
        let next: AsyncIterator<string> | undefined;
        const ask = async (label: string): Promise<string | null> => {
          context.stdout.write(label);
          const answer = await next?.next();
          return answer && !answer.done ? answer.value.trim() : null;
        };
        if (!yes) {
          lines = createInterface({ input: context.stdin, crlfDelay: Infinity, terminal: false });
          next = lines[Symbol.asyncIterator]();
          const reporterPrompt = prepared.prompts.find(({ key }) => key === "reporterEdit");
          if (reporterPrompt) {
            const answer = await ask(promptLabel(reporterPrompt));
            if (answer === null) return { findings: [noTty()] };
            answers.allowReporterEdit = answerBoolean(answer, false);
            prepared = await inspect({ ...options, answers });
            if (prepared.diagnostics.length > 0) return { findings: prepared.diagnostics };
          }
          const testCommandPrompt = prepared.prompts.find(({ key }) => key === "testCommand");
          if (testCommandPrompt) {
            const answer = await ask(promptLabel(testCommandPrompt));
            if (answer === null) return { findings: [noTty()] };
            answers.testCommand = answer;
            prepared = await inspect({ ...options, answers });
            if (prepared.diagnostics.length > 0) return { findings: prepared.diagnostics };
          }
          const unchanged = await unchangedPlanPaths(prepared, { ...options, answers });
          context.stdout.write(`${preflightText(prepared, unchanged)}\n`);
          for (const prompt of prepared.prompts.filter(({ key }) =>
            key !== "reporterEdit" && key !== "localHosts" && key !== "testCommand")) {
            const answer = await ask(promptLabel(prompt));
            if (answer === null) return { findings: [noTty()] };
            if (prompt.key === "purpose") {
              const purpose = answer || (typeof prompt.default === "string" ? prompt.default : "");
              answers.purpose = purpose;
            } else if (prompt.key === "kind") {
              const kind = (answer || prompt.default || "other") as ProjectKind;
              if (!prompt.options?.includes(kind)) {
                return { findings: [diagnostic("init", `invalid project kind: ${kind}`)] };
              }
              answers.kind = kind;
            } else {
              answers.allowReporterEdit = answerBoolean(answer, false);
            }
          }
          if (asksApprover) {
            const answer = await ask("Which GitHub account may answer approval requests? (blank to skip) ");
            if (answer === null) return { findings: [noTty()] };
            const login = answer === "" ? "" : githubLogin(answer);
            if (login === null) {
              return { findings: [diagnostic("init", `not one GitHub account name: ${answer}`)] };
            }
            answers.approverAccount = login;
          }
          const localPrompt = prepared.prompts.find(({ key }) => key === "localHosts");
          if (localPrompt) {
            const available = (localPrompt.local_keys ?? []).filter((key) => !unchanged?.has(localKeyId(key)));
            answers.listedLocalKeys = available.map(({ path: file, pointer }) => `${file}:${pointer}`);
            if (available.length > 0) {
              context.stdout.write(`Will edit locally (outside repository): ${available
                .map(({ host, path, pointer }) => `${host}: ${path}${pointer}`)
                .join(", ")}\n`);
              const answer = await ask(promptLabel(localPrompt));
              if (answer === null) return { findings: [noTty()] };
              answers.allowLocalHosts = answerBoolean(answer, false);
              if (!answers.allowLocalHosts) options.localHosts = false;
              prepared = await inspect({ ...options, answers });
              if (prepared.diagnostics.length > 0) return { findings: prepared.diagnostics };
              if (!answers.allowLocalHosts) {
                context.stdout.write(
                  `No local host settings changed. To add one manually, install the Tenet MCP entry with command ` +
                  `"cmd /c npx -y @vedprakash-m/tenet@${version} mcp".\n`,
                );
              }
            } else if ((localPrompt.local_keys?.length ?? 0) > 0) {
              answers.allowLocalHosts = true;
            }
          }
        } else {
          context.stdout.write(preflightText(prepared, await unchangedPlanPaths(prepared, options)) + "\n");
        }

        // A scripted resume already has the confirmed integrity in its saved plan.
        const resuming = yes && existsSync(path.join(context.cwd, ".tenet", "manifest.pending.json"));
        const integrity = resuming ? undefined : await inspectIntegrity(options);
        if (integrity?.customRegistry) {
          context.stdout.write("Tenet checks the public npm registry for the published package integrity that CI verifies.\n");
        }
        let release = integrity?.release;
        let offline = options.offline === true;
        if (integrity?.finding) {
          const { detail, ...finding } = integrity.finding;
          if (yes) return { findings: [context.verbose ? integrity.finding : finding] };
          context.stdout.write(finding.message + "\n");
          if (context.verbose && detail) context.stdout.write("detail: " + detail + "\n");
          const fallback = await ask("Record local package integrity instead (same as `--offline`)? [y/N] ");
          if (fallback === null) return { findings: [noTty()] };
          if (!answerBoolean(fallback, false)) answers.continue = false;
          else {
            offline = true;
            release = await releaseIntegrity({ ...options, offline });
          }
        }
        if (!yes && answers.continue !== false) {
          const answer = await ask("Continue? [Y/n] ");
          if (answer === null) return { findings: [noTty()] };
          answers.continue = answerBoolean(answer, true);
        }
        lines?.close();

        const value = await install({ ...options, offline, answers }, release);
        if (!offline) {
          for (const finding of value.findings) {
            if (finding.kind === "local-integrity") context.stderr.write(`Warning: ${finding.message}\n`);
          }
        }
        if (!context.json) {
          context.stdout.write(`${successText(value, offline, prepared.facts.runner !== null, prepared.facts.repository.head !== null,
            asksApprover && !value.cancelled && !answers.approverAccount)}\n`);
        }
        return { result: context.json ? value : null, findings: [] };
      } catch (error) {
        return { findings: [handled(error)] };
      } finally {
        lines?.close();
      }
    },
  };
}

export const initCommand = makeInitCommand();

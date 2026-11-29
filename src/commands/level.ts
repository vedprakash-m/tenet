import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { writeAtomic } from "../core/fs.js";
import { fail, type Finding } from "../core/output.js";
import {
  changeLevel,
  PolicyPromotionError,
} from "../policy/modes.js";
import type {
  GateLevel,
  PolicyDecision,
} from "../kernel/cp0050-local-types.js";
import { loadPolicy } from "../policy/index.js";

type LevelOptions = {
  cwd?: string;
  now?: Date;
  decision?: PolicyDecision;
};

type LevelDependencies = {
  level?: typeof level;
};

export async function level(target: GateLevel, options: LevelOptions = {}) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const policy = await loadPolicy({ cwd });
  const result = changeLevel(policy, target, options.decision);
  const filename = path.join(cwd, "tenet.yaml");
  const document = parseDocument(await readFile(filename, "utf8"), {
    merge: false,
    uniqueKeys: true,
  });
  if (document.errors.length > 0) throw document.errors[0] ?? new Error("Invalid tenet.yaml");
  document.setIn(["level"], target);
  await writeAtomic(filename, document.toString({ lineWidth: 0 }));
  return result;
}

function commandFinding(error: unknown): Finding {
  if (error instanceof PolicyPromotionError) {
    return {
      ...fail(
        error.code,
        error.message,
        "Record an approved `change-policy` decision first, then re-run `tenet level`.",
      ),
      rule: error.rule,
      file: "tenet.yaml",
    };
  }
  if (error instanceof Error && (error as Error & { finding?: Finding }).finding) {
    return (error as Error & { finding: Finding }).finding;
  }
  return fail(
    "TN-USAGE-LEVEL",
    error instanceof Error ? error.message : String(error),
    "Choose observe, protect, verify, or assure and retry.",
  );
}

export function makeLevelCommand(dependencies: LevelDependencies = {}): CommandSpec {
  const set = dependencies.level ?? level;
  return {
    ...commandHelp.level,
    async run(context) {
      if (context.args.length !== 1 ||
          !["observe", "protect", "verify", "assure"].includes(context.args[0] ?? "")) {
        return { findings: [fail(
          "TN-USAGE-LEVEL",
          "Choose one target policy level.",
          "Run `tenet level <observe|protect|verify|assure>`.",
        )] };
      }
      try {
        const value = await set(context.args[0] as GateLevel, {
          cwd: context.cwd,
          now: context.now(),
        });
        if (!context.json) {
          context.stdout.write(
            `Level ${value.previous_level} → ${value.level} · ${value.mode_changes.length} mode change(s).\n`,
          );
        }
        return { result: context.json ? value : null, findings: [] };
      } catch (error) {
        return {
          findings: [commandFinding(error)],
          exitCode: error instanceof PolicyPromotionError ? 4 : 1,
        };
      }
    },
  };
}

export const levelCommand = makeLevelCommand();

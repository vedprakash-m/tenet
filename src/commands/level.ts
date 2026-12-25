import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { writeAtomic } from "../core/fs.js";
import { errorFinding, fail, type Finding } from "../core/output.js";
import {
  changeLevel,
  PolicyPromotionError,
  supportsAssure,
} from "../policy/modes.js";
import { message } from "../core/messages.js";
import { policyError } from "../policy/errors.js";
import type { Policy } from "../policy/types.js";
import type {
  GateLevel,
  GateRuleMode,
  PolicyDecision,
} from "../types/cp0050-local-types.js";
import { loadPolicy } from "../policy/index.js";
import { exitCodeFor } from "../core/output.js";
import { storedPolicyDecision } from "./rules.js";
import { securityKeyTypes } from "../verify/person-present.js";

type LevelOptions = {
  cwd?: string;
  now?: Date;
  decision?: PolicyDecision;
};

type LevelDependencies = {
  level?: typeof level;
};

/** What `tenet.yaml` must already hold before the level can be written; the rest is checked by the recorder. */
function assurePrerequisites(policy: Policy): void {
  const missing = [
    ...policy.holdout?.mode === "external" ? [] : ["holdout.mode external"],
    ...policy.holdout?.check ? [] : ["holdout.check"],
    ...policy.holdout?.app ? [] : ["holdout.app"],
    ...policy.owners?.some((owner) => owner.keys?.some((key) =>
      !key.revoked && securityKeyTypes.includes(key.public_key.trim().split(/\s+/u)[0] ?? "")))
      ? [] : ["an owner with a registered security key"],
  ];
  if (missing.length) {
    throw policyError("TN-POLICY-SCHEMA", message("TN-POLICY-SCHEMA", { detail: `assure requires ${missing.join(", ")}` }),
      { file: "tenet.yaml" });
  }
}

export async function level(target: GateLevel, options: LevelOptions = {}) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const policy = await loadPolicy({ cwd });
  const filename = path.join(cwd, "tenet.yaml");
  const source = await readFile(filename, "utf8");
  const document = parseDocument(source, {
    merge: false,
    uniqueKeys: true,
  });
  if (document.errors.length > 0) throw document.errors[0] ?? new Error("Invalid tenet.yaml");
  const raw = document.toJS({ maxAliasCount: 100 }) as {
    standard?: string;
    level?: GateLevel;
    rules?: Record<string, GateRuleMode>;
  };
  if (target === "assure" && supportsAssure(raw.standard ?? policy.standard)) assurePrerequisites(policy);
  const decision = options.decision ??
    await storedPolicyDecision(cwd, undefined, options.now ?? new Date());
  const result = changeLevel({
    standard: raw.standard ?? policy.standard,
    level: raw.level ?? policy.level,
    rules: raw.rules ?? {},
  }, target, decision);
  document.setIn(["level"], target);
  await writeAtomic(filename, document.toString({ lineWidth: 0 }));
  return result;
}

function commandFinding(error: unknown): Finding {
  const finding = errorFinding(error);
  if (finding) return finding;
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
        const finding = commandFinding(error);
        return {
          findings: [finding],
          exitCode: exitCodeFor([finding]),
        };
      }
    },
  };
}

export const levelCommand = makeLevelCommand();

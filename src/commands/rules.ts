import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { writeAtomic } from "../core/fs.js";
import { fail, type Finding } from "../core/output.js";
import type {
  GateRuleMode,
  PolicyDecision,
} from "../types/cp0050-local-types.js";
import { loadPolicy } from "../policy/index.js";
import {
  changeRule,
  PolicyPromotionError,
  ruleDefaults,
  ruleMode,
} from "../policy/modes.js";

type RulesOptions = {
  cwd?: string;
  now?: Date;
  decision?: PolicyDecision;
  policy?: {
    standard?: string;
    level: "observe" | "protect" | "verify" | "assure";
    rules?: Record<string, GateRuleMode>;
  };
  counts?: Record<string, { would_block_count: number; not_useful_count: number }>;
};

export async function rules(
  ruleId?: string,
  mode?: GateRuleMode,
  options: RulesOptions = {},
) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const policy = options.policy ?? await loadPolicy({ cwd });
  if (ruleId === undefined) {
    // CP-0007 will supply record-backed counters; the draft exposes zero until
    // that adapter is available rather than inferring historical counts.
    return {
      rules: Object.keys(ruleDefaults).sort().map((rule) => ({
        rule,
        mode: ruleMode(policy, rule),
        would_block_count: options.counts?.[rule]?.would_block_count ?? 0,
        not_useful_count: options.counts?.[rule]?.not_useful_count ?? 0,
      })),
    };
  }
  if (mode === undefined) {
    return {
      rules: [{
        rule: ruleId,
        mode: ruleMode(policy, ruleId),
        would_block_count: options.counts?.[ruleId]?.would_block_count ?? 0,
        not_useful_count: options.counts?.[ruleId]?.not_useful_count ?? 0,
      }],
    };
  }
  const result = changeRule(policy, ruleId, mode, options.decision);
  const filename = path.join(cwd, "tenet.yaml");
  const document = parseDocument(await readFile(filename, "utf8"), {
    merge: false,
    uniqueKeys: true,
  });
  if (document.errors.length > 0) throw document.errors[0] ?? new Error("Invalid tenet.yaml");
  document.setIn(["rules", ruleId], mode);
  await writeAtomic(filename, document.toString({ lineWidth: 0 }));
  return result;
}

function commandFinding(error: unknown): Finding {
  if (error instanceof PolicyPromotionError) {
    return {
      ...fail(
        error.code,
        error.message,
        "Record an approved `change-policy` decision first, then re-run `tenet rules`.",
      ),
      rule: error.rule,
      file: "tenet.yaml",
    };
  }
  if (error instanceof Error && (error as Error & { finding?: Finding }).finding) {
    return (error as Error & { finding: Finding }).finding;
  }
  return fail(
    "TN-USAGE-RULES",
    error instanceof Error ? error.message : String(error),
    "Run `tenet rules [rule] [observe|advise|enforce]`.",
  );
}

type RulesDependencies = { rules?: typeof rules };

export function makeRulesCommand(dependencies: RulesDependencies = {}): CommandSpec {
  const update = dependencies.rules ?? rules;
  return {
    ...commandHelp.rules,
    async run(context) {
      const [ruleId, mode, ...extra] = context.args;
      if (extra.length > 0 || mode !== undefined &&
          !["observe", "advise", "enforce"].includes(mode)) {
        return { findings: [fail(
          "TN-USAGE-RULES",
          "Use zero, one, or two rule arguments.",
          "Run `tenet rules [rule] [observe|advise|enforce]`.",
        )] };
      }
      try {
        const value = await update(ruleId, mode as GateRuleMode | undefined, {
          cwd: context.cwd,
          now: context.now(),
        });
        if (!context.json) {
          if ("rules" in value) {
            context.stdout.write(`${value.rules.map((item) =>
              `${item.rule} ${item.mode} · would block ${item.would_block_count} · not useful ${item.not_useful_count}`)
              .join("\n")}\n`);
          } else {
            context.stdout.write(`${value.rule} ${value.previous_mode} → ${value.mode}.\n`);
          }
        }
        return { result: context.json ? value : null, findings: [] };
      } catch (error) {
        return {
          findings: [commandFinding(error)],
          exitCode: error instanceof PolicyPromotionError ? 4 : 2,
        };
      }
    },
  };
}

export const rulesCommand = makeRulesCommand();

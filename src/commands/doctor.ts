import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { message } from "../core/messages.js";
import { errorFinding, fail } from "../core/output.js";
import { signingKeyFromEnvironment } from "../core/sign.js";
import { doctorEvaluation } from "../install/doctor.js";
import { readinessReport, readinessText } from "../install/readiness.js";

/** The one place a health result enters readiness. Nothing provides one here yet, so health stays unknown. */
async function areaHealth(): Promise<NonNullable<Parameters<typeof readinessReport>[1]>> {
  return {};
}

type DoctorDependencies = { doctor?: typeof doctorEvaluation };

export function makeDoctorCommand(dependencies: DoctorDependencies = {}): CommandSpec {
  const evaluate = dependencies.doctor ?? doctorEvaluation;
  return {
    ...commandHelp.doctor,
    async run(context) {
      if (context.args.length > 0) {
        const words = message("TN-USAGE-DOCTOR", {
          command: "doctor",
          detail: `unexpected positional arguments: ${context.args.join(", ")}`,
        });
        return { findings: [fail("TN-USAGE-DOCTOR", words.message, words.fix)] };
      }
      try {
        if (context.options["--readiness"] === true) {
          const report = await readinessReport(context.cwd, await areaHealth(),
            { asOf: context.now(), key: signingKeyFromEnvironment(process.env) });
          if (context.json) return { result: report, findings: [] };
          context.stdout.write(readinessText(report));
          return { result: null, findings: [] };
        }
        const evaluation = await evaluate({
          cwd: context.cwd,
          asOf: context.now().toISOString(),
        });
        if (!context.json) {
          const trust = evaluation.trust
            ? [`trust: ${evaluation.trust.guarantee} · T1=${String(evaluation.trust.t1)} · T2=${String(evaluation.trust.t2)} · T3=${String(evaluation.trust.t3)} · T4=${evaluation.trust.t4} · required status=${String(evaluation.trust.merge_requires_status)}`]
            : [];
          context.stdout.write(`${[...evaluation.checks
            .map((check) => `${check.ok ? "✓" : "×"} ${check.name}: ${check.detail}`)
            , ...trust].join("\n")}\n`);
        }
        for (const notice of evaluation.notices ?? []) {
          context.stderr.write(`Warning: ${notice}\n`);
        }
        return {
          result: context.json ? { checks: evaluation.checks } : null,
          findings: evaluation.findings,
          exitCode: evaluation.exitCode,
        };
      } catch (error) {
        const found = errorFinding(error);
        if (found) return { findings: [found] };
        const detail = error instanceof Error ? error.message : String(error);
        const words = message("TN-INTERNAL", { detail });
        return { findings: [fail("TN-INTERNAL", words.message, words.fix)] };
      }
    },
  };
}

export const doctorCommand = makeDoctorCommand();

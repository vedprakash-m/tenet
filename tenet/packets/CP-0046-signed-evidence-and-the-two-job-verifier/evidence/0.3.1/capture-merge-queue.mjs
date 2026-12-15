import { readFile } from "node:fs/promises";
import { api, options, positiveInteger, save } from "./forge-evidence.mjs";

const args = options(["branch", "c1", "c2", "p2", "c1-bundle", "c2-bundle"],
  "Capture active merge-queue rules and two candidate deliveries. With --branch alone, capture availability before queueing.");
if (!args.branch) throw new Error("Supply the protected --branch.");
const { repo } = args;
const owner = api(`repos/${repo}`, "{name:.full_name, owner_type:.owner.type, visibility}");
const rules = api(`repos/${repo}/rules/branches/${encodeURIComponent(args.branch)}`);
const available = owner.owner_type === "Organization" && owner.visibility === "public" &&
  rules.some(({ type, parameters }) => type === "merge_queue" && parameters?.grouping_strategy === "HEADGREEN") &&
  rules.some(({ type, parameters }) => type === "required_status_checks" &&
    parameters?.required_status_checks?.some(({ context }) => context === "Tenet"));
if (!available || (!args.c1 && !args.c2)) {
  await save(args.output, { status: available ? "rules-observed" : "unavailable", owner, rules });
  if (!available) process.exitCode = 1;
} else {
  const c1 = positiveInteger(args.c1, "c1");
  const c2 = positiveInteger(args.c2, "c2");
  const p2 = positiveInteger(args.p2, "p2");
  if (c1 === c2 || !args["c1-bundle"] || !args["c2-bundle"]) {
    throw new Error("Supply two distinct run IDs and the matching bundle JSON paths.");
  }
  async function candidate(id, file) {
    const run = api(`repos/${repo}/actions/runs/${id}`,
      "{id,url:.html_url,name,event,status,head_sha,run_attempt}");
    const bundle = JSON.parse(await readFile(file, "utf8"));
    if (run.name !== "Tenet tests" || run.event !== "merge_group" || run.status !== "completed" ||
        !bundle["x-candidate-id"] || !bundle["x-candidate-ref"]) {
      throw new Error(`Missing completed merge_group evidence for run ${id}.`);
    }
    return { run, id: bundle["x-candidate-id"], ref: bundle["x-candidate-ref"],
      members: bundle["x-member-work"], tested: bundle.tested };
  }
  const first = await candidate(c1, args["c1-bundle"]);
  const second = await candidate(c2, args["c2-bundle"]);
  if (first.id === second.id || first.run.head_sha === second.run.head_sha ||
      JSON.stringify(second.members) !== JSON.stringify([`pr-${p2}`])) {
    throw new Error("C2 must be a distinct P2-only candidate.");
  }
  await save(args.output, { status: "captured", owner, rules, first, second,
    remaining: "Bind the records, checks and receipt to these heads. Prove C1 stale on first write and collect reruns.",
  });
}

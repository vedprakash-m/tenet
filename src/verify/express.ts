// The express lane (catalog R-092). Only the recorder grants it, from the base commit's policy and from what it
// measured itself; nothing the change or its author writes is read. Anything missing or unreadable refuses.
import { setTimeout as delay } from "node:timers/promises";
import picomatch from "picomatch";
import { git } from "../core/git.js";
import { jcs } from "../core/hash.js";
import type { Policy } from "../policy/index.js";
import { match } from "../policy/selectors.js";
import type { ProofCard } from "../types/generated.js";
import type { RecordsStore } from "./records.js";

export type ExpressChange = { files: Array<{ path: string; lines: number | null; special: boolean }> };
export type ExpressGrant = {
  granted: boolean;
  advisory: boolean;
  reasons: string[];
  areas: Array<{ area: string; count: number; limit: number }>;
};
type Check = { name: string; outcome: string; exit_code: number | null };
export type ExpressInput = {
  policy: Policy;
  change: ExpressChange | undefined;
  card: ProofCard;
  checks: Check[];
  run: { startedAt: string; conclusion?: string | null | undefined };
  signed: boolean;
  pr: number;
  /** The forge's own word; only "open" can be granted. */
  state: "open" | "closed" | undefined;
  store: RecordsStore;
  wait?: (() => Promise<unknown>) | undefined;
};

// Never express, whatever the project says: Tenet's own surfaces, and configuration, data and flags, which change
// behavior at run time. `express.denied` adds to this list; nothing takes away from it.
const neverExpress = [
  "tenet.yaml", "tenet.lock", ".tenet/**", ".github/**", "**/CODEOWNERS", "**/.gitattributes", "**/.gitmodules",
  "**/*.{json,jsonc,json5,yaml,yml,toml,ini,env,properties,xml,cfg,conf,csv,tsv,sql,tf,tfvars,lock,plist}",
  "**/.env*", "**/*.config.*", "**/Dockerfile*", "**/*.dockerfile",
  "**/{config,configs,settings,migrations,flags,data}/**", "**/*flag*", "**/*flag*/**",
];

export async function readExpressChange(base: string, tested: string, cwd: string): Promise<ExpressChange> {
  const range = ["--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "-z", base, tested, "--"];
  const [raw, numbers] = await Promise.all([
    git(["diff", "--raw", ...range], { cwd }),
    git(["diff", "--numstat", ...range], { cwd }),
  ]);
  const lines = new Map(numbers.split("\0").filter(Boolean).map((entry) => {
    const [added, deleted, ...name] = entry.split("\t");
    return [name.join("\t"), added === "-" || deleted === "-" ? null : Number(added) + Number(deleted)];
  }));
  const fields = raw.split("\0");
  const files: ExpressChange["files"] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [before = "", after = ""] = (fields[index] ?? "").slice(1).split(" ");
    const path = fields[index + 1] ?? "";
    files.push({ path, lines: lines.get(path) ?? null,
      special: [before, after].some((mode) => mode === "120000" || mode === "160000") });
  }
  return { files };
}

function claimReasons({ policy, card, checks, run, signed, state }: ExpressInput): string[] {
  const reasons: string[] = [];
  if (state !== "open") reasons.push("the pull request is not known to be open");
  if ((policy.level === "verify" || policy.level === "assure") && !signed) reasons.push("no signing attest job");
  if (run.conclusion !== "success") reasons.push("the test run did not succeed");
  reasons.push(...card.degraded, ...card.rules.map((rule) => rule.reason));
  if (card.tests.report !== "ok" || card.tests.total < 1 || card.tests.failed) reasons.push("no passing test report");
  if (card.weakening.found || card.weakening.not_checked.length) reasons.push("test weakening found or not checked");
  if (card.protected.length || card.workflow_changed) reasons.push("protected files changed");
  if (card.blessings_changed.length || card.deltas.length) reasons.push("specification changed");
  const health = card.health?.totals;
  if (health && (health.regressed || health.unknown || card.tamper?.length)) reasons.push("health is not holding");
  if (!checks.length) reasons.push("no check results");
  for (const name of policy.lane_checks?.express ?? []) {
    if (!checks.some((check) => check.name === name)) reasons.push(`required check ${name} has no result`);
  }
  for (const check of checks) {
    if (check.outcome !== "success" || check.exit_code !== 0) reasons.push(`check ${check.name} did not pass`);
  }
  return reasons;
}

function changeReasons(policy: Policy, change: ExpressChange | undefined): string[] {
  const limits = policy.express;
  if (!limits) return ["express is not configured"];
  if (!change) return ["the change could not be read"];
  if (!change.files.length) return ["no changed files"];
  const records = (policy.paths?.records ?? "tenet").replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
  const denied = [...neverExpress, ...(records && records !== "." ? [`${records}/**`] : []),
    ...(policy.protect ?? []), ...(limits.denied ?? [])]
    .map((glob) => picomatch(glob, { dot: true, nocase: true }));
  const reasons = change.files.filter((file) => denied.some((matches) => matches(file.path)))
    .map((file) => `denied path ${file.path}`);
  if (change.files.some((file) => file.special)) reasons.push("a link or submodule changed");
  if (change.files.some((file) => file.lines === null)) reasons.push("a file has no line count");
  const lines = change.files.reduce((sum, file) => sum + (file.lines ?? 0), 0);
  if (change.files.length > limits.max_files) reasons.push(`${change.files.length} files, limit ${limits.max_files}`);
  if (lines > limits.max_lines) reasons.push(`${lines} lines, limit ${limits.max_lines}`);
  return reasons;
}

function touchedAreas(policy: Policy, change: ExpressChange): string[] {
  const areas = Object.entries(policy.areas ?? {}).filter(([name, area]) => !name.startsWith("x-") && area.paths)
    .map(([name, area]) => ({ name, paths: area.paths ?? [] }));
  // The last matching area owns a file, as elsewhere in policy.
  return [...new Set(change.files.map((file) =>
    areas.filter((area) => match(area.paths, file.path)).at(-1)?.name ?? "(no area)"))].sort();
}

type Line = { pr: number; head: string; areas: Record<string, number> };

const positive = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) > 0;

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Exactly what takeSlots writes; anything else is damage. */
function isLine(value: unknown): value is Line {
  if (!plain(value) || Object.keys(value).sort().join() !== "areas,head,pr") return false;
  const { pr, head, areas } = value;
  if (!positive(pr) || typeof head !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) return false;
  if (!plain(areas)) return false;
  const counts = Object.entries(areas);
  return counts.length > 0 && counts.every(([name, count]) => name !== "" && positive(count));
}

/** Every line is checked before any is used or added to: one bad line refuses the whole day. */
function readLines(text: string): Line[] {
  // A file cut short would also damage whatever is appended to it.
  if (text && !text.endsWith("\n")) throw new Error("damaged express count");
  const seen = new Map<string, string>();
  return text.split("\n").filter(Boolean).map((raw) => {
    const line: unknown = JSON.parse(raw);
    if (!isLine(line)) throw new Error("damaged express count");
    // A later push writes its own line; two lines for the same push must say the same.
    const push = `${line.pr} ${line.head}`;
    const said = jcs(line);
    if ((seen.get(push) ?? said) !== said) throw new Error("damaged express count");
    seen.set(push, said);
    return line;
  });
}

/** Takes one slot in each touched area, by compare-and-swap, so two runs cannot both take the last one. */
async function takeSlots(input: ExpressInput, areas: string[]): Promise<Pick<ExpressGrant, "reasons" | "areas">> {
  const limit = input.policy.express?.per_area_daily ?? 0;
  const day = new Date(input.run.startedAt).toISOString().slice(0, 10);
  const path = `express/${day}.jsonl`;
  const head = input.card.tested.head;
  for (let retry = 0; retry <= 8; retry += 1) {
    const snapshot = await input.store.read([path]);
    const text = snapshot.files[path] ?? "";
    const lines = readLines(text);
    const kept = lines.find((line) => line.pr === input.pr && line.head === head);
    // A redelivery shows what it showed the first time.
    if (kept) {
      return { reasons: [], areas: Object.entries(kept.areas).map(([area, count]) => ({ area, count, limit })) };
    }
    const used = areas.map((area) => ({ area, limit, count: new Set(lines
      .filter((line) => line.pr !== input.pr && Object.hasOwn(line.areas, area)).map((line) => line.pr)).size }));
    const full = used.filter((item) => item.count >= limit);
    if (full.length) {
      return { areas: used, reasons: full.map((item) => `${item.area} reached its limit of ${limit} today`) };
    }
    const taken = used.map((item) => ({ ...item, count: item.count + 1 }));
    const line = jcs({ pr: input.pr, head, areas: Object.fromEntries(taken.map(({ area, count }) => [area, count])) });
    if (await input.store.write(snapshot, { [path]: `${text}${line}\n` }, `tenet: express pr-${input.pr}`)) {
      return { reasons: [], areas: taken };
    }
    if (retry < 8) await (input.wait ?? (() => delay(500 + Math.floor(Math.random() * 2501))))();
  }
  throw new Error("express count was not kept");
}

export async function expressGrant(input: ExpressInput): Promise<ExpressGrant> {
  const advisory = input.policy.level !== "verify" && input.policy.level !== "assure";
  const reasons = [...new Set([...claimReasons(input), ...changeReasons(input.policy, input.change)])];
  if (reasons.length || !input.change) return { granted: false, advisory, reasons, areas: [] };
  try {
    const slots = await takeSlots(input, touchedAreas(input.policy, input.change));
    return { granted: !slots.reasons.length, advisory, ...slots };
  } catch {
    return { granted: false, advisory, reasons: ["the daily count could not be read or kept"], areas: [] };
  }
}

export function expressLine(grant: ExpressGrant): string {
  const counts = grant.areas.map(({ area, count, limit }) => `${area} ${count}/${limit} today`);
  if (!grant.granted) return ["Express: refused", grant.reasons.join("; ")].join(" · ");
  return ["Express: granted", ...(grant.advisory ? ["advisory"] : []), "ends at checked, before merge", ...counts].join(" · ");
}

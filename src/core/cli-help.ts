import type { CommandSpec } from "./commands.js";

export type CommandHelp = Pick<CommandSpec, "name" | "description" | "usage" | "options" | "checkEnvironment">;

export const commandHelp = {
  agent: {
    name: "agent",
    description: "Check reference agent cards, permissions, and references",
    usage: "tenet agent check [card] [--json]",
  },
  assign: {
    name: "assign",
    description: "Create a bound agent step assignment",
    usage: "tenet assign --step <step> [--work <work>] [--attempt <n>]",
    options: ["--work <work>", "--step <step>", "--attempt <n>"],
  },
  bless: {
    name: "bless",
    description: "Read and bless specification sections in your terminal",
    usage: "tenet bless [doc] [section]",
    options: ["--doc <path>", "--section <slug>"],
  },
  board: {
    name: "board",
    description: "Show specification state and spec debt",
    usage: "tenet board [--all] [--since <ref>] [--fetch] [--open] [--durability]",
    options: [
      { flags: "--all" },
      { flags: "--since <ref>", description: "Show records changed since a ref" },
      { flags: "--fetch", description: "Fetch the records ref before reading" },
      { flags: "--open", description: "Publish now.md and now.html, then open it" },
      { flags: "--durability", description: "Show 30-day durability cohorts and gaps" },
    ],
  },
  build: {
    name: "build",
    description: "Regenerate managed host bindings",
    usage: "tenet build --target agents-md [--check] | --target claude-code [--check | --remove]",
    options: ["--target <target>", "--check", "--remove"],
  },
  check: {
    name: "check",
    description: "Check specification structure and integrity",
    usage: "tenet check [paths...] [--paths <paths>] [--pack [path]] [--ci --base <ref>]",
    options: [
      { flags: "--paths <paths>" },
      { flags: "--pack [path]" },
      { flags: "--ci" },
      { flags: "--base <ref>" },
    ],
  },
  context: {
    name: "context",
    description: "Select specification context",
    usage: "tenet context [--paths <paths...>] [--ids <ids>] [--query <text>] [--include-drafts] [--budget-tokens <n>]",
    options: [
      { flags: "--paths <paths...>", description: "Paths, comma-separated or repeat --paths" },
      { flags: "--ids <ids>" },
      { flags: "--query <text>" },
      { flags: "--include-drafts" },
      { flags: "--budget-tokens <n>" },
    ],
  },
  close: {
    name: "close",
    description: "Compute and close a work item's endpoint",
    usage: "tenet close [--work <work>] [--cancel | --supersede <work>] [--reason <text>]",
    options: ["--work <work>", "--cancel", "--supersede <work>", "--reason <text>"],
  },
  decide: {
    name: "decide",
    description: "Answer a locally provable work decision",
    usage: "tenet decide <request-id> --option <option> [--work <work>] [--reason <text>]",
    options: ["--work <work>", "--option <option>", "--reason <text>"],
  },
  doctor: {
    name: "doctor",
    description: "Check the Tenet installation and required tools",
    usage: "tenet doctor [--readiness]",
    options: ["--readiness"],
    checkEnvironment: false,
  },
  escalate: {
    name: "escalate",
    description: "Block a work item and request a decision",
    usage: "tenet escalate --reason <text> [--work <work>] [--trigger <event>]",
    options: ["--work <work>", "--reason <text>", "--trigger <event>"],
  },
  fix: {
    name: "fix",
    description: "Repair mechanical specification problems",
    usage: "tenet fix [--dry-run] [--diff]",
    options: [{ flags: "--dry-run", description: "Preview repairs" }, { flags: "--diff", description: "Preview repairs as a unified diff" }],
  },
  init: {
    name: "init",
    description: "Install Tenet in the current repository",
    usage: "tenet init [--yes] [--host <name>] [--local-hosts] [--vendor] [--force]",
    options: ["--yes", "--host <name>", "--local-hosts", "--vendor", "--force"],
  },
  import: {
    name: "import",
    description: "Import local issue or pull-request exports, or Markdown files and folders, as work packets",
    usage: "tenet import <path> [--format folder|issues|pull-requests] [--dry-run] [--json]",
    options: [
      { flags: "--format <folder|issues|pull-requests>" },
      { flags: "--dry-run" },
      { flags: "--json" },
    ],
  },
  inspect: {
    name: "inspect",
    description: "Inspect work events, decisions, leases, runs, and pins",
    usage: "tenet inspect [--work <work>]",
    options: ["--work <work>"],
  },
  intake: {
    name: "intake",
    description: "Record what was decided about a request",
    usage: "tenet intake --source <ref> (--show | --disposition <admitted|linked|deferred|rejected|already-resolved> --reason <text> [--work <id>] [--resolution <ref>] [--review-after <utc>] [--supersedes <event-id>...])",
    options: [
      { flags: "--source <ref>", description: "Stable reference to the request, never its text" },
      { flags: "--show", description: "Read the current disposition" },
      { flags: "--disposition <name>" },
      { flags: "--reason <text>", description: "One line, without credentials" },
      { flags: "--work <id>" },
      { flags: "--resolution <ref>" },
      { flags: "--review-after <utc>" },
      { flags: "--supersedes <event-id...>" },
    ],
  },
  lease: {
    name: "lease",
    description: "Take or renew an advisory work lease",
    usage: "tenet lease [--work <work>] [--paths <paths...>] [--minutes <n>]",
    options: ["--work <work>", "--paths <paths...>", "--minutes <n>"],
  },
  level: {
    name: "level",
    description: "Read or change the project policy level",
    usage: "tenet level <observe|protect|verify|assure>",
  },
  move: {
    name: "move",
    description: "Move a work item to a station or holding status",
    usage: "tenet move --work <work> --to <station|status> [--reason <text>]",
    options: ["--work <work>", "--to <station>", "--reason <text>"],
  },
  new: {
    name: "new",
    description: "Create a work packet and branch",
    usage: "tenet new --title <text> --type <type> --work-type <type> [--lane <lane>] [--base <branch>] [--parent <work>] [--purpose <purpose>] [--improvement <reference>] [--request <id>]",
    options: ["--title <text>", "--type <type>", "--work-type <type>", "--lane <lane>", "--base <branch>", "--parent <work>", "--purpose <purpose>", "--improvement <reference>", "--request <id>"],
  },
  next: {
    name: "next",
    description: "Show a work item's next actions",
    usage: "tenet next [--work <work>]",
    options: ["--work <work>"],
  },
  onboard: {
    name: "onboard",
    description: "Inspect your project and prepare a specification drafting assignment",
    options: ["--inventory-only", "--refresh", "--layout <layout>", "--card", "--pr <number>"],
  },
  remove: {
    name: "remove",
    description: "Remove Tenet-owned installation files",
    usage: "tenet remove [--yes]",
    options: ["--yes"],
  },
  record: {
    name: "record",
    description: "Record a run event or independent test pin",
    usage: "tenet record [--work <work>] (--pin-tests | --run <file>)",
    options: ["--work <work>", "--pin-tests", "--run <file>"],
  },
  release: {
    name: "release",
    description: "Release an advisory work lease",
    usage: "tenet release <lease-id> [--work <work>]",
    options: ["--work <work>"],
  },
  resolve: {
    name: "resolve",
    description: "Request forge resolution of an event conflict",
    usage: "tenet resolve --keep <event-id> [--work <work>] [--reason <text>]",
    options: ["--work <work>", "--keep <event-id>", "--reason <text>"],
  },
  result: {
    name: "result",
    description: "Accept a step result and append its proposed events",
    usage: "tenet result <result-file> [--work <work>]",
    options: ["--work <work>"],
  },
  resume: {
    name: "resume",
    description: "Finish partly appended local effects and report next actions",
    usage: "tenet resume [--work <work>]",
    options: ["--work <work>"],
  },
  rules: {
    name: "rules",
    description: "Read rule modes or change one rule",
    usage: "tenet rules [rule] [observe|advise|enforce]",
  },
  skill: {
    name: "skill",
    description: "List kit and project skills used by host bindings",
    usage: "tenet skill list [--host <host>]",
    options: ["--host <host>"],
  },
  sign: {
    name: "sign",
    description: "Print and sign a stored person-present decision payload; <request> is sha256:<64 hex digits>",
    usage: "tenet sign <request> [--actor <id>] [--choice <id>] [--key <path>]",
    options: ["--actor <id>", "--choice <id>", "--key <path>"],
  },
  split: {
    name: "split",
    description: "Move a specification section into a part",
    usage: "tenet split <document> <section>",
  },
  status: {
    name: "status",
    description: "Show current work state, requests, leases, and conflicts",
    usage: "tenet status [--work <work>] [--reviews]",
    options: ["--work <work>", "--reviews"],
  },
  task: {
    name: "task",
    description: "Complete a work task",
    usage: "tenet task done <task-id> [--work <work>]",
    options: ["--work <work>"],
  },
  upgrade: {
    name: "upgrade",
    description: "Upgrade Tenet-owned files to the installed version",
    usage: "tenet upgrade",
  },
  verify: {
    name: "verify",
    description: "Run checks, collect a bundle, or record CI proof",
    options: ["--run-checks", "--bundle", "--record", "--local", "--work <work>"],
  },
  mcp: { name: "mcp", description: "Serve the Tenet MCP tools over stdio", usage: "tenet mcp" },
} satisfies Record<string, CommandHelp>;

export function usage(extensions: Iterable<CommandHelp>): string {
  const commands = [...new Set([...Object.values(commandHelp), ...extensions])]
    .map((spec) => `  ${spec.name.padEnd(18)} ${spec.description ?? ""}`.trimEnd())
    .sort();
  return [
    "Tenet",
    "",
    "Usage: tenet [global options] <command> [options]",
    "",
    "Global options:",
    "  --cwd <path>    Run in another repository",
    "  --json          Write one JSON envelope to stdout",
    "  --quiet         Suppress successful human output",
    "  --verbose       Show additional human output",
    "  --offline       Work without the network: skip registry lookups, or refuse commands that need it",
    "  --version       Print the installed version",
    "  --help, -h      Print this help",
    "",
    ...(commands.length > 0 ? ["Commands:", ...commands, ""] : []),
  ].join("\n");
}

export function commandUsage(spec: CommandHelp): string {
  const options = (spec.options ?? []).map((option) => {
    const flags = typeof option === "string" ? option : option.flags;
    const description = typeof option === "string" ? "" : option.description;
    return `  ${flags.padEnd(20)} ${description ?? ""}`.trimEnd();
  });
  return [
    `Usage: ${spec.usage ?? `tenet ${spec.name}`}`,
    "",
    spec.description ?? "",
    ...(options.length > 0 ? ["", "Options:", ...options] : []),
    "",
    "Global options:",
    "  --cwd <path>    Run in another repository",
    "  --json          Write one JSON envelope to stdout",
    "  --quiet         Suppress successful human output",
    "  --verbose       Show additional human output",
    "  --offline       Work without the network: skip registry lookups, or refuse commands that need it",
  ].join("\n");
}

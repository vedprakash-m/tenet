import { pinCommit, readBlobsById, readRawTree } from "../core/git.js";
import { message } from "../core/messages.js";
import { validate } from "../core/schema.js";
import type { Event, Finding } from "../types/generated.js";

type EventReadContext = { cwd?: string; records_dir?: string; store?: "project" | "records" };
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function eventFinding(file: string | null, schema: string, pointer: string): Finding {
  return {
    code: "TN-SCHEMA", severity: "error", rule: null, file, line: null,
    ...message("TN-SCHEMA", { path: file ?? "", schema, pointer }),
  };
}

export async function readEvents(
  revision: string,
  work: string,
  context: EventReadContext = {},
): Promise<{ revision: string; events: Event[]; findings: Finding[] }> {
  if (!/^(?:pr-\d+|CP-[A-Z0-9]+)$/.test(work)) throw new Error("invalid work identifier");
  const records = (context.records_dir ?? "tenet").replace(/\/+$/, "");
  if (records.startsWith("/") || records.includes("\\") || records.split("/").some((part) => part === "." || part === "..")) {
    throw new Error("invalid project records directory");
  }
  const root = Buffer.from(records + "/").toString("latin1");
  const pinned = await pinCommit(revision, context);
  const tree = await readRawTree(pinned, context);
  const selected = tree.filter((entry) => {
    const file = entry.path.toString("latin1");
    if (context.store === "records") return file.startsWith("works/" + work + "/events/") &&
      /^[^/]+\.json$/.test(file.slice(("works/" + work + "/events/").length));
    if (!file.startsWith(root)) return false;
    const relative = file.slice(root.length);
    if (/^events\/\d{4}-\d{2}\/[^/]+\.json$/.test(relative)) return true;
    const match = /^packets\/([^/]+)\/events\/[^/]+\.json$/.exec(relative);
    return match?.[1] === work || match?.[1]?.startsWith(work + "-") === true;
  }).sort((a, b) => Buffer.compare(a.path, b.path));

  const blobs = await readBlobsById(selected.filter((entry) => entry.mode === "100644" || entry.mode === "100755")
    .map(({ oid }) => oid), context);
  const events: Event[] = [];
  const findings: Finding[] = [];
  for (const entry of selected) {
    const file = entry.path.toString("utf8");
    let value: unknown;
    try {
      const bytes = blobs.get(entry.oid);
      if (!bytes || !/^100(?:644|755)$/.test(entry.mode)) throw new Error("not a regular blob");
      value = JSON.parse(decoder.decode(bytes));
    } catch {
      findings.push(eventFinding(file, "event", ""));
      continue;
    }
    const checked = validate("event", value, { propertyPointers: true });
    if (!checked.ok) {
      for (const pointer of [...new Set(checked.errors.map(({ pointer }) => pointer))].sort()) {
        findings.push(eventFinding(file, "event", pointer));
      }
      continue;
    }
    const event = value as Event;
    const name = file.slice(file.lastIndexOf("/") + 1);
    if (name !== event.id + ".json") {
      findings.push(eventFinding(file, "event", "/id"));
      continue;
    }
    const monthly = entry.path.toString("latin1").startsWith(root + "events/");
    if (!monthly && event.work !== work) {
      findings.push(eventFinding(file, "event", "/work"));
      continue;
    }
    // Monthly streams can contain foreign events named by a selected event.
    events.push(event);
  }
  const referenced = new Set(events.filter((event) => event.work === work).flatMap((event) => event.prev));
  return { revision: pinned, events: events.filter((event) => event.work === work || referenced.has(event.id)), findings };
}

import { jcs, sha256 } from "../core/hash.js";
import { message } from "../core/messages.js";
import type { Finding } from "../core/output.js";
import type { Acceptance } from "./types.js";

export function parseAcceptance(text: string): Acceptance {
  const implementationIds = new Set<string>();
  const items: Acceptance["items"] = [];
  const seen = new Set<string>();
  const problems: Finding[] = [];
  let heading = false;
  let fence: string | undefined;
  let commentOpen = false;
  const lines = text.replaceAll("\r\n", "\n").split("\n");

  for (const [index, raw] of lines.entries()) {
    const marker = fenceMarker(raw);
    const run = marker?.[1];
    if (fence) {
      if (run && run[0] === fence[0] && run.length >= fence.length && !marker?.[2]?.trim()) fence = undefined;
      continue;
    }
    if (!commentOpen) {
      fence = openingFence(marker);
      if (fence) continue;
    }

    const visible = withoutComments(raw, commentOpen);
    commentOpen = visible.open;
    const line = visible.text;
    if (line !== raw) {
      fence = openingFence(fenceMarker(line));
      if (fence) continue;
    }
    if (!heading) {
      heading = /^ {0,3}#{2,3}[ \t]+Acceptance[ \t]*$/.test(line);
      continue;
    }
    if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) break;

    const implementation = /^Implements:\s*(.+)$/.exec(line)?.[1];
    if (implementation) {
      for (const value of implementation.split(",")) {
        const id = value.trim();
        if (id) implementationIds.add(id);
      }
      continue;
    }

    const tagged = /^\s*[-*]\s*(?:\[[ xX]\]\s*)?\[(AB-\d+)\]\s+(.+)$/.exec(line);
    const id = tagged?.[1];
    const itemText = tagged?.[2]?.trim();
    if (!id || !itemText) {
      if (/^\s*[-*](?:\s|$)/.test(line)) problems.push(acceptanceProblem(index + 1));
      continue;
    }
    if (seen.has(id)) {
      problems.push(acceptanceProblem(index + 1, id));
      continue;
    }
    seen.add(id);
    items.push({ id, text: itemText });
  }

  const implementsInOrder = [...implementationIds];
  const digest = sha256(jcs({
    implements: [...implementsInOrder].sort(ascii),
    items: items.map(({ id, text }) => ({ id, text: text.replace(/\s+/g, " ") }))
      .sort((left, right) => ascii(left.id, right.id)),
  }));
  return { implements: implementsInOrder, items, digest, problems };
}

function fenceMarker(line: string): RegExpExecArray | null {
  return /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
}

function openingFence(marker: RegExpExecArray | null): string | undefined {
  const run = marker?.[1];
  return run && (run[0] === "~" || !marker?.[2]?.includes("\x60")) ? run : undefined;
}

function withoutComments(line: string, open: boolean): { text: string; open: boolean } {
  let cursor = 0;
  let text = "";
  let removed = open;
  const append = (value: string): void => {
    if (!value) return;
    if (removed && text) {
      const before = /[ \t]+$/.exec(text)?.[0] ?? "";
      const after = /^[ \t]+/.exec(value)?.[0] ?? "";
      if (before || after) {
        text = text.slice(0, text.length - before.length) + " " + value.slice(after.length);
      } else {
        text += value;
      }
    } else {
      text += value;
    }
    removed = false;
  };
  while (cursor < line.length) {
    if (open) {
      const end = line.indexOf("-->", cursor);
      if (end === -1) break;
      cursor = end + 3;
      open = false;
    } else {
      const start = commentStart(line, cursor);
      if (start === -1) {
        append(line.slice(cursor));
        break;
      }
      append(line.slice(cursor, start));
      cursor = start + 4;
      open = true;
      removed = true;
    }
  }
  return { text, open };
}

function commentStart(line: string, cursor: number): number {
  for (let index = cursor; index < line.length; index += 1) {
    if (line[index] === "\x60" && !escaped(line, index)) {
      let end = index;
      while (line[end] === "\x60") end += 1;
      const closing = closingBackticks(line, end, end - index);
      if (closing !== -1) index = closing + end - index - 1;
      else index = end - 1;
    } else if (line.startsWith("<!--", index)) {
      return index;
    }
  }
  return -1;
}

function escaped(line: string, index: number): boolean {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && line[cursor] === "\\"; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function closingBackticks(line: string, cursor: number, length: number): number {
  for (let index = cursor; index < line.length; index += 1) {
    if (line[index] !== "\x60") continue;
    let end = index;
    while (line[end] === "\x60") end += 1;
    if (end - index === length) return index;
    index = end - 1;
  }
  return -1;
}

function acceptanceProblem(line: number, id?: string): Finding {
  const location = { severity: "error", rule: null, file: null, line } as const;
  if (id === undefined) {
    return {
      ...location,
      code: "TN-ACC-MISSING-ID",
      ...message("TN-ACC-MISSING-ID"),
    };
  }
  return {
    ...location,
    code: "TN-ACC-DUP-ID",
    ...message("TN-ACC-DUP-ID", { id }),
  };
}

function ascii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

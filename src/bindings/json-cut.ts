/**
 * Takes one entry and its one separating comma out of JSON text and leaves every other character as it
 * was. The text must already parse.
 */
type Entry = { key: string | number; start: number; value: number; end: number };

const space = /[\t\n\r ]*/y;
const string = /"(?:[^"\\]|\\.)*"/y;
const literal = /[^\t\n\r ,\]}]+/y;

function after(pattern: RegExp, text: string, at: number): number {
  pattern.lastIndex = at;
  return pattern.test(text) ? pattern.lastIndex : at;
}

/** The members of the object or array that opens at `at`, and where it ends. */
function container(text: string, at: number): { entries: Entry[]; end: number } {
  const object = text[at] === "{";
  const entries: Entry[] = [];
  let next = after(space, text, at + 1);
  while (next < text.length && text[next] !== "}" && text[next] !== "]") {
    const start = next;
    let key: string | number = entries.length;
    let value = start;
    if (object) {
      const named = after(string, text, start);
      key = JSON.parse(text.slice(start, named)) as string;
      value = after(space, text, after(space, text, named) + 1);
    }
    const end = valueEnd(text, value);
    entries.push({ key, start, value, end });
    next = after(space, text, end);
    if (text[next] === ",") next = after(space, text, next + 1);
  }
  return { entries, end: next + 1 };
}

function valueEnd(text: string, at: number): number {
  if (text[at] === "{" || text[at] === "[") return container(text, at).end;
  return after(text[at] === '"' ? string : literal, text, at);
}

export function cutJson(text: string, path: readonly (string | number)[]): string {
  let at = after(space, text, 0);
  let entries: Entry[] = [];
  let index = -1;
  for (const key of path) {
    entries = container(text, at).entries;
    // As in JSON.parse, the last of two equal keys is the one that counts.
    index = entries.findLastIndex((entry) => entry.key === key);
    const found = entries[index];
    if (!found) return text;
    at = found.value;
  }
  const entry = entries[index];
  if (!entry) return text;
  const following = entries[index + 1];
  const previous = entries[index - 1];
  // The first of several takes the comma after it; any other takes the one before it.
  if (previous) return text.slice(0, previous.end) + text.slice(entry.end);
  return text.slice(0, entry.start) + text.slice(following ? following.start : entry.end);
}

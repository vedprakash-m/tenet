import { readSpecMatter, validateSpecMatter } from "./front-matter.js";
import { sectionDigest, slugFor } from "./sections.js";
const lineLocations = new WeakMap();
const docMatters = new WeakMap();
const sectionLocations = new WeakMap();
const messageByCode = {
    "TN-SPEC-DUP-ID": [
        "Duplicate specification ID {id}.",
        "Run `tenet fix` to assign a new ID, or remove the duplicate {id} item.",
    ],
    "TN-SPEC-DUP-SECTION": [
        "Duplicate section slug {slug}.",
        "Rename or merge the repeated {slug} heading.",
    ],
    "TN-SPEC-MISSING-ID": [
        "Specification line needs an ID.",
        "Run `tenet fix` or prefix the line with an unused ID.",
    ],
    "TN-SPEC-REQ-META": [
        "Requirement metadata has an invalid token `{token}`: check closing braces, allowed keys, and origin.",
        "Fix `{token}` in the `{…}` metadata block with allowed keys and valid origin.",
    ],
};
function finding(code, file, line, values = {}) {
    const templates = messageByCode[code] ?? ["", ""];
    const fill = (template) => template.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? `{${key}}`);
    return {
        code,
        severity: "error",
        rule: null,
        file,
        line,
        message: fill(templates[0]),
        fix: fill(templates[1]),
    };
}
function portable(path) {
    return path.replaceAll("\\", "/").replace(/^\.\/+/, "");
}
function nullable(value) {
    if (value === null || value === undefined)
        return null;
    const text = String(value).trim();
    return text === "" || text === "-" || text === "—" ? null : text;
}
function nonEmptyText(value) {
    if (value === null || value === undefined)
        return null;
    const text = String(value).trim();
    return text === "" ? null : text;
}
function commaList(value) {
    const text = nullable(value);
    if (text === null)
        return [];
    return text.split(",").map((part) => part.trim()).filter(Boolean);
}
function metadataList(value) {
    const text = nonEmptyText(value);
    if (text === null)
        return [];
    return text.split(",").map((part) => part.trim()).filter(Boolean);
}
function record(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function keyLookup(row, key) {
    const expected = key.toLowerCase().replace(/[_\s]+/g, "");
    for (const [candidate, value] of Object.entries(row)) {
        if (candidate.toLowerCase().replace(/[_\s]+/g, "") === expected)
            return value;
    }
    return undefined;
}
function isOrigin(value) {
    return value === "observed" || value === "documented" || value === "asked" || value === "inferred";
}
function outsideInlineCode(value) {
    const output = [...value];
    for (let index = 0; index < value.length;) {
        if (value[index] !== "`") {
            index += 1;
            continue;
        }
        let length = 1;
        while (value[index + length] === "`")
            length += 1;
        const delimiter = "`".repeat(length);
        let close = value.indexOf(delimiter, index + length);
        while (close >= 0 && (value[close - 1] === "`" || value[close + length] === "`")) {
            close = value.indexOf(delimiter, close + 1);
        }
        if (close < 0) {
            index += length;
            continue;
        }
        for (let cursor = index; cursor < close + length; cursor += 1)
            output[cursor] = " ";
        index = close + length;
    }
    return output.join("");
}
function metadataRange(value) {
    const outside = outsideInlineCode(value);
    const trimmed = outside.trimEnd();
    const close = trimmed.length - 1;
    if (close < 0)
        return null;
    const open = trimmed.lastIndexOf("{");
    if (trimmed[close] === "}") {
        if (open >= 0 && open < close)
            return { kind: "block", open, close };
        return null;
    }
    const completedMidLine = open >= 0 ? trimmed.indexOf("}", open + 1) : -1;
    if (open >= 0 && completedMidLine < 0 && /:/.test(trimmed.slice(open + 1))) {
        return { kind: "malformed" };
    }
    return null;
}
function hasTrailingMetadata(value) {
    const outside = outsideInlineCode(value);
    const range = metadataRange(value);
    if (range === null)
        return false;
    if (range.kind === "malformed") {
        const body = outside.slice(outside.lastIndexOf("{") + 1);
        return /(?:^|\s|;)(?:origin|cites|serves|scope|adopted_by|adopted by)\s*:/.test(body);
    }
    const body = outside.slice(range.open + 1, range.close);
    return /(?:^|\s|;)(?:origin|cites|serves|scope|adopted_by|adopted by)\s*:/.test(body);
}
function parseMetadata(raw, prefix, initial = {}) {
    const grouped = prefix === "V" ? "(?:[A-Z]+)?" : "";
    const idMatch = new RegExp(`^(${escapeRegExp(prefix)}-${grouped}\\d+)(?:\\s+(.*))?$`).exec(raw.trim());
    if (!idMatch)
        return null;
    const id = idMatch[1] ?? "";
    let text = (idMatch[2] ?? "").trim();
    let metadata;
    const range = metadataRange(text);
    if (range?.kind === "malformed")
        return requirementMetadataFinding("closing braces");
    if (range?.kind === "block") {
        const { open, close } = range;
        metadata = {};
        const body = text.slice(open + 1, close);
        text = text.slice(0, open).trim();
        for (const field of body.split(";")) {
            const pair = /^([^:]+):([\s\S]*)$/.exec(field.trim());
            if (!pair)
                return requirementMetadataFinding(field.trim() || "field");
            const key = pair[1]?.trim().toLowerCase().replace(/\s+/g, "_");
            const value = pair[2]?.trim() ?? "";
            if (!key || !["origin", "cites", "serves", "scope", "adopted_by"].includes(key)) {
                return requirementMetadataFinding(key || "unknown");
            }
            metadata[key] = value;
        }
    }
    else {
        const outside = /(?:^|\s)(origin|cites|serves|scope|adopted_by|adopted by)\s*:/.exec(outsideInlineCode(text));
        if (outside?.[1])
            return requirementMetadataFinding(outside[1].replace(/\s+/g, "_"));
    }
    let origin = initial.origin ?? null;
    if (metadata?.origin !== undefined) {
        if (!isOrigin(metadata.origin))
            return requirementMetadataFinding("origin");
        origin = metadata.origin;
    }
    const cites = initial.cites ?? metadataList(metadata?.cites);
    const serves = initial.serves ?? metadataList(metadata?.serves);
    const scope = initial.scope === undefined ? nonEmptyText(metadata?.scope) : initial.scope;
    const adopted = initial.adopted_by === undefined ? nonEmptyText(metadata?.adopted_by) : initial.adopted_by;
    return { id, text, origin, cites, serves, scope, adopted_by: adopted };
}
function requirementMetadataFinding(token = "closing braces or allowed keys") {
    return finding("TN-SPEC-REQ-META", null, null, { token });
}
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
export function parseRequirement(input, opts = {}) {
    const prefix = opts.prefix ?? "R";
    const file = opts.file === undefined ? null : portable(opts.file);
    const line = opts.line ?? null;
    if (typeof input !== "string") {
        const id = nullable(keyLookup(input, "id"));
        if (id === null)
            return finding("TN-SPEC-MISSING-ID", file, line);
        const excluded = new Set([
            "id", "origin", "cites", "serves", "scope", "adoptedby", "adopted_by",
        ]);
        let selected = nullable(keyLookup(input, "requirement"));
        if (selected === null)
            selected = nullable(keyLookup(input, "rule"));
        if (selected === null) {
            for (const [key, value] of Object.entries(input)) {
                const clean = key.toLowerCase().replace(/[\s_]+/g, "");
                if (!excluded.has(clean) && !/^release$|^guarantee$|^status$/.test(clean)) {
                    const candidate = nullable(value);
                    if (candidate !== null) {
                        selected = candidate;
                        break;
                    }
                }
            }
        }
        const parsed = parseMetadata(`${id} ${selected ?? ""}`.trim(), prefix);
        if (parsed === null || "code" in parsed) {
            return parsed === null
                ? finding("TN-SPEC-MISSING-ID", file, line)
                : { ...parsed, file, line };
        }
        const overrides = {};
        const origin = keyLookup(input, "origin");
        const cleanOrigin = nullable(origin);
        if (cleanOrigin !== null) {
            if (!isOrigin(cleanOrigin))
                return finding("TN-SPEC-REQ-META", file, line);
            overrides.origin = cleanOrigin;
        }
        const cites = keyLookup(input, "cites");
        if (nullable(cites) !== null)
            overrides.cites = commaList(cites);
        const serves = keyLookup(input, "serves");
        if (nullable(serves) !== null)
            overrides.serves = commaList(serves);
        const scope = keyLookup(input, "scope");
        if (nullable(scope) !== null)
            overrides.scope = nullable(scope);
        const adopted = keyLookup(input, "adopted by") ?? keyLookup(input, "adopted_by");
        if (nullable(adopted) !== null)
            overrides.adopted_by = nullable(adopted);
        return { ...parsed, ...overrides };
    }
    const withoutBullet = input.trim().replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, "");
    const parsed = parseMetadata(withoutBullet, prefix);
    if (parsed === null)
        return finding("TN-SPEC-MISSING-ID", file, line);
    if ("code" in parsed)
        return { ...parsed, file, line };
    lineLocations.set(parsed, line ?? 0);
    return parsed;
}
function frontMatterLines(text) {
    const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    const lines = normalized.split("\n");
    const end = lines[0]?.trim() === "---" ? lines.findIndex((line, index) => index > 0 && line.trim() === "---") : -1;
    return { normalized, lines, end };
}
export function specificationBody(text) {
    const { normalized, lines, end } = frontMatterLines(text);
    return end < 0 ? normalized : lines.slice(end + 1).join("\n");
}
export function lineNeedsSpecificationId(section, source, prefix) {
    if (/^Completeness checklist$/i.test(section.heading.trim()))
        return false;
    if (section.heading === "Conflicts" || section.heading === "Open questions")
        return false;
    if (!/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/.test(source))
        return false;
    const cleaned = source.trim().replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, "");
    const vision = section.level === "L0" ||
        section.slug === "vision" ||
        /\bvision\b/i.test(section.heading);
    const expected = vision
        ? /^V-(?:[A-Z]+)?\d+\b/
        : new RegExp(`^${escapeRegExp(prefix)}-\\d+\\b`);
    if (expected.test(cleaned))
        return false;
    return vision ||
        section.slug === "requirements" ||
        /\brequirements?\b/i.test(section.heading) ||
        hasTrailingMetadata(source);
}
export function isOpenSpecItem(item, field) {
    if (field === "questions" && !/^Q-\d+$/.test(item.id))
        return false;
    return !item.checked || !(field === "conflicts" ? item.resolution : item.answer);
}
export function isEscalationDocument(doc) {
    const tenet = doc.front?.tenet;
    if (!tenet || typeof tenet !== "object" || Array.isArray(tenet))
        return false;
    return tenet.spec !== undefined &&
        tenet.doc === "escalation";
}
export function isSpecificationDocument(doc) {
    return !isEscalationDocument(doc);
}
export function openItemsFor(doc, section, field) {
    return doc.sections.flatMap((part) => part[field]).filter((item) => isOpenSpecItem(item, field) &&
        (item.section === null || item.section === section.slug || item.section === section.heading ||
            item.section === `${doc.path}#${section.slug}`));
}
function fenceStart(line) {
    const backticks = /^(?: {0,3})(`{3,})([^`]*)$/.exec(line);
    if (backticks?.[1]) {
        return { character: "`", length: backticks[1].length };
    }
    const tildes = /^(?: {0,3})(~{3,})(.*)$/.exec(line);
    if (tildes?.[1]) {
        return { character: "~", length: tildes[1].length };
    }
    return null;
}
function fenceEnd(line, fence) {
    const escaped = fence.character === "`" ? "`" : "~";
    return new RegExp(`^ {0,3}${escaped}{${String(fence.length)},}\\s*$`).test(line);
}
function sectionRecord(front, slug) {
    const sections = record(front?.sections);
    if (!sections)
        return {};
    const direct = record(sections[slug]);
    if (direct)
        return direct;
    const folded = slug.toLowerCase();
    for (const [candidate, value] of Object.entries(sections)) {
        if (candidate.toLowerCase() === folded)
            return record(value) ?? {};
    }
    return {};
}
function makeSection(slug, heading, body, front, startLine, headingLine) {
    const meta = sectionRecord(front, slug);
    const tenet = record(front?.tenet);
    const level = nullable(meta.level) ?? nullable(tenet?.level);
    const state = nullable(meta.state) ?? "draft";
    const normalized = body.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    const text = normalized && !normalized.endsWith("\n") ? `${normalized}\n` : normalized;
    const section = {
        slug,
        heading,
        level,
        text,
        digest: sectionDigest(normalized),
        requirements: [],
        vision_items: [],
        conflicts: [],
        questions: [],
        applies_to: Array.isArray(meta.applies_to)
            ? meta.applies_to.map(String)
            : [],
        state,
        blessed_digest: nullable(meta.blessed_digest),
        blessed_at_rev: nullable(meta.blessed_at_rev),
        anchors: record(meta.anchors)
            ? Object.fromEntries(Object.entries(meta.anchors).map(([key, value]) => [key, String(value)]))
            : {},
        blessed_copy: nullable(meta.blessed_copy),
        flags: Array.isArray(meta.flags) ? meta.flags.map(String) : [],
        owner: nullable(meta.owner) ?? nullable(tenet?.owner),
    };
    sectionLocations.set(section, { heading: headingLine, start: startLine });
    return section;
}
function skipStandaloneComments(lines, start) {
    let index = start;
    while (lines[index]?.trimStart().startsWith("<!--")) {
        let closingLine = index;
        let close = -1;
        for (; closingLine < lines.length; closingLine += 1) {
            const source = lines[closingLine] ?? "";
            close = source.indexOf("-->");
            if (close !== -1)
                break;
        }
        if (closingLine === lines.length)
            return closingLine;
        if (lines[closingLine]?.slice(close + 3).trim())
            break;
        index = closingLine + 1;
    }
    return index;
}
function isTableSeparator(line) {
    const cells = tableCells(line);
    return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}
function tableCells(line) {
    let text = line.trim();
    if (text.startsWith("|"))
        text = text.slice(1);
    if (text.endsWith("|"))
        text = text.slice(0, -1);
    return text.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}
function rowRecord(headers, line) {
    const values = tableCells(line);
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
}
function parseSpecial(section, line, lineNumber, conflicts, questions, seen, problems, path) {
    const match = /^\s*[-*+]\s+(?:\[([ xX])\]\s+)?([A-Z]+-\d+)\b(.*)$/.exec(line);
    if (!match?.[2])
        return;
    const id = match[2];
    if (seen.has(id)) {
        problems.push(finding("TN-SPEC-DUP-ID", path, lineNumber, { id }));
        return;
    }
    seen.add(id);
    const isQuestion = section.heading === "Open questions";
    let tail = match[3]?.trim() ?? "";
    let namedSection = null;
    const sectionMatch = /^\(section:\s*([^)]+)\)\s*/.exec(tail);
    if (sectionMatch?.[1]) {
        namedSection = sectionMatch[1].trim() || null;
        tail = tail.slice(sectionMatch[0].length);
    }
    const field = /(?:^|[\s;|])(resolution|answer):\s*([\s\S]+)$/i.exec(tail);
    const fieldName = field?.[1]?.toLowerCase();
    let value;
    if (field?.[1] && field[2]) {
        value = field[2].trim() || undefined;
        tail = tail.slice(0, field.index).trim().replace(/[;|]\s*$/, "").trim();
    }
    const option = /\s*\|\s*\d+:\s*[\s\S]*$/.exec(tail);
    if (option?.index !== undefined)
        tail = tail.slice(0, option.index).trim();
    const parsed = {
        id,
        checked: match[1]?.toLowerCase() === "x",
        section: namedSection,
        text: tail,
        ...(fieldName === "resolution" && value ? { resolution: value } : {}),
        ...(fieldName === "answer" && value ? { answer: value } : {}),
    };
    lineLocations.set(parsed, lineNumber);
    (isQuestion ? questions : conflicts).push(parsed);
}
function addItem(result, section, vision, seen, problems, path, line) {
    if ("code" in result) {
        problems.push(result);
        return;
    }
    if (seen.has(result.id)) {
        problems.push(finding("TN-SPEC-DUP-ID", path, line, { id: result.id }));
        return;
    }
    seen.add(result.id);
    lineLocations.set(result, line);
    (vision ? section.vision_items : section.requirements).push(result);
}
function parseStatements(section, prefix, seen, problems, path) {
    const lines = section.text ? section.text.replace(/\n$/, "").split("\n") : [];
    const vision = section.level === "L0" ||
        section.slug === "vision" ||
        /\bvision\b/i.test(section.heading);
    const special = section.heading === "Conflicts" || section.heading === "Open questions";
    const location = sectionLocations.get(section) ?? { start: 0, heading: 0 };
    let fence = null;
    for (let index = 0; index < lines.length; index += 1) {
        const source = lines[index] ?? "";
        const line = location.start + index;
        if (/^Completeness checklist$/i.test(section.heading.trim()) &&
            /^\s*[-*+]\s+\[[ xX]\]\s+/.test(source))
            continue;
        if (fence) {
            if (fenceEnd(source, fence))
                fence = null;
            continue;
        }
        const nextFence = fenceStart(source);
        if (nextFence) {
            fence = nextFence;
            continue;
        }
        const nextContent = skipStandaloneComments(lines, index);
        if (nextContent !== index) {
            index = nextContent - 1;
            continue;
        }
        if (special) {
            parseSpecial(section, source, line, section.conflicts, section.questions, seen, problems, path);
            continue;
        }
        if (source.includes("|") && index + 1 < lines.length) {
            const headers = tableCells(source);
            const separator = skipStandaloneComments(lines, index + 1);
            if (headers[0]?.toLowerCase().replace(/\s+/g, "") === "id" &&
                isTableSeparator(lines[separator] ?? "")) {
                index = separator + 1;
                for (; index < lines.length; index += 1) {
                    index = skipStandaloneComments(lines, index);
                    const candidate = lines[index] ?? "";
                    if (!candidate.trim() || !candidate.includes("|"))
                        break;
                    const row = rowRecord(headers, candidate);
                    const rowLine = location.start + index;
                    const item = parseRequirement(row, { prefix: vision ? "V" : prefix, file: path, line: rowLine });
                    addItem(item, section, vision, seen, problems, path, rowLine);
                }
                index -= 1;
                continue;
            }
        }
        const itemPrefix = vision ? "V" : prefix;
        const item = /^\s*[-*+]\s+/.test(source)
            ? parseRequirement(source, { prefix: itemPrefix, file: path, line })
            : null;
        if (item && !("code" in item)) {
            addItem(item, section, vision, seen, problems, path, line);
        }
        else if (item && "code" in item) {
            if (item.code !== "TN-SPEC-MISSING-ID" || lineNeedsSpecificationId(section, source, prefix)) {
                addItem(item, section, vision, seen, problems, path, line);
            }
        }
        else if (lineNeedsSpecificationId(section, source, prefix)) {
            problems.push(finding("TN-SPEC-MISSING-ID", path, line));
        }
    }
}
export function parseDoc(path, text, opts = {}) {
    const filename = portable(path);
    const matter = readSpecMatter(text);
    const { body, bodyLine } = matter;
    const top = record(matter.data);
    const front = top && record(top.tenet) ? top : null;
    const header = !front ? validateSpecMatter(filename, matter).finding : null;
    const problems = header ? [header] : [];
    const lines = body.split("\n");
    const raw = [];
    let current = null;
    let fence = null;
    const slugs = new Set();
    let position = 0;
    const startSection = (heading, line) => {
        position += 1;
        const slug = slugFor(heading, position);
        if (slugs.has(slug)) {
            problems.push(finding("TN-SPEC-DUP-SECTION", filename, line, { slug }));
        }
        else {
            slugs.add(slug);
        }
        current = { slug, heading, bodyLines: [], start: line + 1, headingLine: line };
        raw.push(current);
    };
    for (let index = 0; index < lines.length; index += 1) {
        const source = lines[index] ?? "";
        const line = bodyLine + index;
        const active = current;
        if (fence) {
            active?.bodyLines.push(source);
            if (fenceEnd(source, fence))
                fence = null;
            continue;
        }
        const nextFence = fenceStart(source);
        if (nextFence) {
            fence = nextFence;
            active?.bodyLines.push(source);
            continue;
        }
        const nextContent = skipStandaloneComments(lines, index);
        if (nextContent !== index) {
            for (; index < nextContent; index += 1)
                active?.bodyLines.push(lines[index] ?? "");
            index -= 1;
            continue;
        }
        const heading = /^## (.*)$/.exec(source);
        if (heading?.[1] !== undefined) {
            startSection(heading[1], line);
        }
        else {
            active?.bodyLines.push(source);
        }
    }
    if (!current) {
        const preamble = lines.join("\n");
        if (preamble.trim())
            raw.push({
                slug: "_preamble",
                heading: "",
                bodyLines: lines,
                start: bodyLine,
                headingLine: bodyLine - 1,
            });
    }
    else {
        const firstHeading = raw.find((section) => section.headingLine !== -1);
        if (firstHeading) {
            const beforeCount = firstHeading.headingLine - bodyLine;
            const preambleLines = lines.slice(0, beforeCount);
            if (preambleLines.some((line) => line.trim())) {
                raw.unshift({
                    slug: "_preamble",
                    heading: "",
                    bodyLines: preambleLines,
                    start: bodyLine,
                    headingLine: bodyLine - 1,
                });
            }
        }
    }
    const sections = raw.map((item) => makeSection(item.slug, item.heading, item.bodyLines.join("\n"), front, item.start, item.headingLine));
    const seen = new Set();
    for (const section of sections)
        parseStatements(section, opts.prefix ?? "R", seen, problems, filename);
    const doc = { path: filename, front, sections, problems };
    docMatters.set(doc, matter);
    return doc;
}
export function specMatter(doc) {
    const matter = docMatters.get(doc);
    if (!matter)
        throw new TypeError("Expected a parsed specification");
    return matter;
}
export function itemLine(item) {
    const line = lineLocations.get(item);
    return line && line > 0 ? line : null;
}
export function sectionLocation(section) {
    return sectionLocations.get(section) ?? { heading: 0, start: 0 };
}

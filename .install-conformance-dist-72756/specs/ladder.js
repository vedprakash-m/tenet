import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { isSpecificationDocument, itemLine, parseDoc } from "./parse.js";
function portable(value) {
    return value.replaceAll("\\", "/");
}
function relative(root, filename) {
    return portable(path.relative(root, filename));
}
async function walk(root, skipRoot) {
    const files = [];
    for (const entry of await readdir(root, { withFileTypes: true })) {
        if (skipRoot &&
            (entry.name === ".git" ||
                entry.name === ".tenet" ||
                entry.name === "node_modules" ||
                entry.name === "dist" ||
                entry.name === "build"))
            continue;
        const filename = path.join(root, entry.name);
        if (entry.isDirectory())
            files.push(...await walk(filename, skipRoot));
        else if (entry.isFile() && entry.name.endsWith(".md"))
            files.push(filename);
    }
    return files;
}
function levelOrder(level) {
    if (level === null)
        return 5;
    return /^(L[0-4])$/.test(level) ? Number(level.slice(1)) : 5;
}
function reportProjectDuplicates(entries) {
    const seen = new Map();
    for (const entry of entries) {
        for (const section of entry.doc.sections) {
            const items = [
                ...section.requirements,
                ...section.vision_items,
                ...section.conflicts,
                ...section.questions,
            ];
            for (const item of items) {
                if (seen.has(item.id)) {
                    const problem = {
                        code: "TN-SPEC-DUP-ID",
                        severity: "error",
                        rule: null,
                        file: entry.path,
                        line: itemLine(item),
                        message: `Duplicate specification ID ${item.id}.`,
                        fix: `Run \`tenet fix\` to assign a new ID, or remove the duplicate ${item.id} item.`,
                    };
                    entry.doc.problems.push(problem);
                }
                else {
                    seen.set(item.id, { path: entry.path, line: itemLine(item) });
                }
            }
        }
    }
}
async function readEntry(cwd, filename, options) {
    try {
        const stat = await lstat(filename);
        if (!stat.isFile() || !filename.endsWith(".md"))
            return null;
        const text = await readFile(filename, "utf8");
        const pathname = relative(cwd, filename);
        options.texts?.set(pathname, text);
        const document = parseDoc(pathname, text);
        if (!document.front || typeof document.front.tenet !== "object")
            return null;
        const tenet = document.front.tenet;
        if (tenet.spec === undefined)
            return null;
        if (!options.includeNonSpecifications && !isSpecificationDocument(document))
            return null;
        const level = typeof tenet.level === "string" ? tenet.level : null;
        return { path: pathname, level, doc: document };
    }
    catch (error) {
        if (error.code === "ENOENT")
            return null;
        throw error;
    }
}
export async function ladder(options = {}) {
    const cwd = path.resolve(options.cwd ?? process.cwd());
    const root = options.specs_dir === undefined
        ? cwd
        : path.resolve(cwd, options.specs_dir);
    let filenames;
    if (options.files !== undefined) {
        filenames = options.files.map((filename) => path.isAbsolute(filename) ? filename : path.resolve(cwd, filename));
    }
    else if (options.specs_dir !== undefined) {
        filenames = await walk(root, false);
    }
    else {
        filenames = await walk(root, true);
    }
    const result = (await Promise.all(filenames.map((filename) => readEntry(cwd, filename, options))))
        .filter((entry) => entry !== null);
    const sorted = result.sort((left, right) => levelOrder(left.level) - levelOrder(right.level) ||
        (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    reportProjectDuplicates(sorted);
    return sorted;
}

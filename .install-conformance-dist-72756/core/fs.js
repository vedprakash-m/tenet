import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
const retryableRenameCodes = new Set(["EPERM", "EBUSY", "EACCES"]);
function isWithin(root, target) {
    const relative = path.relative(root, target);
    return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}
async function nearestExisting(target) {
    let current = target;
    for (;;) {
        try {
            await lstat(current);
            return current;
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
            const parent = path.dirname(current);
            if (parent === current)
                throw error;
            current = parent;
        }
    }
}
function pathEscape(value) {
    const error = new Error(`TN-PATH-ESCAPE: path is outside the repository: ${value}`);
    error.code = "TN-PATH-ESCAPE";
    return error;
}
export async function confine(value, root = process.cwd()) {
    if (typeof value !== "string" || value.length === 0 || value.includes("\0"))
        throw pathEscape(value);
    const portable = value.replaceAll("\\", "/");
    if (path.posix.isAbsolute(portable) || path.win32.isAbsolute(value) || portable.startsWith("//")) {
        throw pathEscape(value);
    }
    const parts = portable.split("/");
    if (parts.includes(".."))
        throw pathEscape(value);
    const lexicalRoot = path.resolve(root);
    const target = path.resolve(lexicalRoot, ...parts.filter((part) => part !== "" && part !== "."));
    if (!isWithin(lexicalRoot, target))
        throw pathEscape(value);
    let rootReal;
    try {
        rootReal = await realpath(lexicalRoot);
    }
    catch {
        throw pathEscape(value);
    }
    const existing = await nearestExisting(target);
    const existingReal = await realpath(existing);
    if (!isWithin(rootReal, existingReal))
        throw pathEscape(value);
    if (existing !== target) {
        const suffix = path.relative(existing, target);
        const resolved = path.resolve(existingReal, suffix);
        if (!isWithin(rootReal, resolved))
            throw pathEscape(value);
    }
    return target.replaceAll(path.sep, "/");
}
export async function writeAtomic(filename, value, options = {}) {
    const parent = path.dirname(filename);
    await mkdir(parent, { recursive: true });
    const temporary = path.join(parent, `.${path.basename(filename)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
    let handle;
    try {
        handle = await open(temporary, "wx", options.mode);
        await handle.writeFile(value);
        await handle.sync();
        await handle.close();
        handle = undefined;
        const renameFile = options.renameFile ?? rename;
        const retryDelay = options.retryDelay ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
        for (let attempt = 0; attempt < 6; attempt += 1) {
            try {
                await renameFile(temporary, filename);
                return;
            }
            catch (error) {
                const code = error.code;
                if (!retryableRenameCodes.has(code ?? "") || attempt >= 5)
                    throw error;
                await retryDelay(10 * (attempt + 1));
            }
        }
    }
    catch (error) {
        if (handle)
            await handle.close().catch(() => undefined);
        await rm(temporary, { force: true });
        throw error;
    }
}

import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import {
	link,
	mkdir,
	open,
	readFile,
	rename,
	rm,
	stat,
} from "node:fs/promises";
import path from "node:path";

export function isMissingPath(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	return code === "ENOENT" || code === "ENOTDIR";
}

export async function pathExists(filename: string): Promise<boolean> {
	try {
		await stat(filename);
		return true;
	} catch (error) {
		if (isMissingPath(error)) return false;
		throw error;
	}
}

export async function readJson<T>(filename: string): Promise<T> {
	return JSON.parse(await readFile(filename, "utf8")) as T;
}

export async function writeJsonAtomic(
	filename: string,
	value: unknown,
	mode: "replace" | "exclusive" = "replace",
	options: {
		renameFile?: typeof rename;
		retryDelay?: (milliseconds: number) => Promise<void>;
	} = {},
): Promise<void> {
	await mkdir(path.dirname(filename), { recursive: true });
	const temporary = `${filename}.${process.pid}.${randomUUID()}.tmp`;
	const flags = mode === "exclusive" ? "wx" : "w";
	const file = await open(temporary, flags, 0o600);
	try {
		await file.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
		await file.sync();
		await file.close();
		await renameExclusive(temporary, filename, mode, options);
	} catch (error) {
		await file.close().catch(() => undefined);
		await rm(temporary, { force: true });
		throw error;
	}
}

async function renameExclusive(
	source: string,
	destination: string,
	mode: "replace" | "exclusive",
	options: {
		renameFile?: typeof rename;
		retryDelay?: (milliseconds: number) => Promise<void>;
	},
): Promise<void> {
	if (mode === "replace") {
		await replaceFile(source, destination, options);
		return;
	}
	try {
		await link(source, destination);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		const exists = new Error(`File already exists: ${destination}`);
		(exists as NodeJS.ErrnoException).code = "EEXIST";
		throw exists;
	}
	await rm(source, { force: true });
}

async function replaceFile(
	source: string,
	destination: string,
	options: {
		renameFile?: typeof rename;
		retryDelay?: (milliseconds: number) => Promise<void>;
	},
): Promise<void> {
	const renameFile = options.renameFile ?? rename;
	const retryDelay = options.retryDelay ?? ((milliseconds) =>
		new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
	for (let attempt = 0; ; attempt += 1) {
		try {
			await renameFile(source, destination);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if ((code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") || attempt === 5) throw error;
			await retryDelay(10 * (attempt + 1));
		}
	}
}

export function safeSegment(value: string): string {
	const encoded = encodeURIComponent(value).replaceAll("%", "_");
	if (encoded.length === 0 || encoded === "." || encoded === "..") {
		throw new Error(`Unsafe runner work key: ${value}`);
	}
	return encoded;
}

export function inside(parent: string, child: string): boolean {
	const relative = path.relative(canonicalPath(parent), canonicalPath(child));
	return (
		relative !== "" &&
		!relative.startsWith(`..${path.sep}`) &&
		relative !== ".." &&
		!path.isAbsolute(relative)
	);
}

export function canonicalPath(filename: string): string {
	const absolute = path.resolve(filename);
	try {
		return realpathSync.native(absolute);
	} catch (error) {
		if (isMissingPath(error)) return absolute;
		throw error;
	}
}

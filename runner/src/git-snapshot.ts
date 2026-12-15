import { git } from "./tools.js";

export async function indexSnapshot(
	cwd: string,
): Promise<Map<string, string>> {
	const listed = await git(cwd, ["ls-files", "--stage", "-z"]);
	const index = new Map<string, string>();
	for (const entry of listed.stdout.split("\0").filter(Boolean)) {
		const separator = entry.indexOf("\t");
		if (separator < 0) throw new Error("Git index entry was malformed");
		const filename = entry.slice(separator + 1);
		if (
			filename.startsWith(".tenet/runner/requests/") ||
			filename.startsWith(".tenet/runner/results/")
		) {
			continue;
		}
		index.set(filename, entry.slice(0, separator));
	}
	return index;
}

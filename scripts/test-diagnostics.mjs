function nameOf(event) {
	const data = event.data ?? {};
	const file = data.file ?? data.details?.file ?? "";
	const name = data.name ?? data.details?.name ?? "(unnamed test)";
	return file ? `${file}: ${name}` : name;
}

function failureOf(event) {
	const error = event.data?.details?.error;
	const message = error?.message ?? error?.cause?.message;
	return typeof message === "string" ? message.replace(/\s+/g, " ").trim() : "";
}

export default async function* testDiagnostics(source) {
	for await (const event of source) {
		if (event.type === "test:start") {
			yield `TENET TEST START ${nameOf(event)}\n`;
		} else if (event.type === "test:pass") {
			yield `TENET TEST END pass ${nameOf(event)}\n`;
		} else if (event.type === "test:fail") {
			const failure = failureOf(event);
			yield `TENET TEST END fail ${nameOf(event)}${failure ? `: ${failure}` : ""}\n`;
		}
	}
}

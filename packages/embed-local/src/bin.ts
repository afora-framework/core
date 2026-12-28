#!/usr/bin/env node
/** `afora-embed-local download`: the explicit download of a model. */
import { parseArgs } from "node:util";
import { localEmbedder } from "./local";

const USAGE =
	"usage: afora-embed-local download [--model owner/name --revision <commit>] [--cache-dir <folder>]";

function read() {
	try {
		const { values, positionals } = parseArgs({
			allowPositionals: true,
			options: {
				model: { type: "string" },
				revision: { type: "string" },
				"cache-dir": { type: "string" },
			},
		});
		return positionals.join(" ") === "download" ? values : undefined;
	} catch {
		return undefined;
	}
}

const values = read();
if (!values) {
	console.error(USAGE);
	process.exitCode = 2;
} else {
	try {
		const embedder = localEmbedder({
			model: values.model,
			revision: values.revision,
			cacheDir: values["cache-dir"],
		});
		await embedder.download();
		console.log(`downloaded ${embedder.name}`);
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}

/**
 * Runs in a Bun subprocess of `afora_probe`: imports the application that was
 * generated for it, starts it on an empty store in memory, calls it and
 * prints the report between markers. Its environment holds no variable of
 * the server, and `fetch` reaches nothing: the requests are handed to the
 * handlers of the outputs, and nothing listens on a port.
 */
import { writeSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { probe, sampleOf } from "./probe-checks";
import { isObject, objects } from "./receipt";

const START = "\n<<<AFORA_PROBE>>>\n";
const END = "\n<<<END_AFORA_PROBE>>>\n";

function answer(result: unknown): never {
	writeSync(1, `${START}${JSON.stringify(result)}${END}`);
	// The application may keep timers open.
	process.exit(0);
}

const [entry] = process.argv.slice(2);
if (!entry) throw new Error("Usage: probe-child <entry>");

globalThis.fetch = Object.assign(
	() => Promise.reject(new Error("The probe makes no request.")),
	{ preconnect() {} },
);

type Handler = (request: Request) => Response | Promise<Response>;

try {
	const { App, testApplicationOf } = (await import(
		pathToFileURL(entry).href
	)) as {
		App: { describe(): Record<string, unknown> };
		testApplicationOf(app: unknown): Promise<{
			describe(): unknown;
			outputs: Record<string, { build?: () => unknown }>;
		}>;
	};
	let count = 0;
	for (const [, { fields }] of objects(App.describe().environments)) {
		for (const [name, field] of objects(fields)) {
			if (process.env[name] !== undefined || field.optional === true) continue;
			const value = sampleOf(
				isObject(field.schema) ? field.schema : {},
				++count,
			);
			if (value !== undefined) process.env[name] = String(value);
		}
	}
	const app = await testApplicationOf(App);
	const handlers: Record<string, Handler> = {};
	for (const [name, output] of Object.entries(app.outputs)) {
		const built = output.build?.() as { fetch?: Handler } | undefined;
		if (typeof built?.fetch === "function") {
			handlers[name] = (request) => (built.fetch as Handler)(request);
		}
	}
	answer(
		await probe({ description: App.describe(), handlers, env: process.env }),
	);
} catch (error) {
	// Only generated code and packages of afora run here, on made-up values.
	const text = error instanceof Error ? `${error.name}: ${error.message}` : "";
	answer({ error: text.slice(0, 500) });
}

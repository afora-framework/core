// The child of the Node executor of the tests: one execution per process,
// run by `node --permission --disallow-code-generation-from-strings
// --max-old-space-size=<MiB>`. Reads the request on the first line of
// stdin, then the replies of the calls; writes the calls and the outcome to
// stdout, one JSON line each.
import { createInterface } from "node:readline";
import vm from "node:vm";

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const lines = createInterface({ input: process.stdin });
const pending = new Map();
let request;
let next = 0;

const call = (name, input) =>
	new Promise((resolve) => {
		const id = next++;
		pending.set(id, resolve);
		let text;
		try {
			text = JSON.stringify(input ?? {});
		} catch {
			text = undefined;
		}
		write({ type: "call", id, name, input: text });
	});

lines.on("line", (line) => {
	const message = JSON.parse(line);
	if (request === undefined) {
		request = message;
		run().then(write, (error) =>
			write({
				type: "done",
				outcome: {
					ok: false,
					problem: { kind: "error", message: String(error?.message ?? error) },
				},
			}),
		);
		return;
	}
	pending.get(message.id)?.(message.outcome);
	pending.delete(message.id);
});

async function run() {
	const quiet = () => {};
	const context = vm.createContext(
		{
			console: Object.freeze({
				log: quiet,
				info: quiet,
				warn: quiet,
				error: quiet,
				debug: quiet,
			}),
			setTimeout: (fn, ms) =>
				typeof fn === "function" ? setTimeout(fn, ms) : undefined,
			clearTimeout: (id) => clearTimeout(id),
			queueMicrotask: (fn) => queueMicrotask(fn),
			structuredClone: (value) => structuredClone(value),
			atob: (text) => atob(text),
			btoa: (text) => btoa(text),
			TextEncoder,
			TextDecoder,
			URL,
			URLSearchParams,
			__aforaCall: call,
		},
		{ codeGeneration: { strings: false, wasm: false } },
	);
	const prepare = new vm.Script(`(function (allowed, names, maxResult) {
		"use strict";
		const call = globalThis.__aforaCall;
		const stringify = JSON.stringify;
		const encoder = new TextEncoder();
		class ToolError extends Error {
			constructor(problem) {
				super(typeof problem.detail === "string" ? problem.detail : String(problem.title ?? "The tool answered a problem."));
				this.name = "ToolError";
				this.status = problem.status;
				this.problem = problem;
			}
		}
		const tools = Object.create(null);
		for (const name of names) {
			tools[name] = async (input) => {
				const outcome = await call(name, input);
				if (outcome && outcome.ok === true) return outcome.value;
				throw new ToolError(outcome && outcome.problem ? outcome.problem : { title: "InternalError", status: 500 });
			};
		}
		Object.freeze(tools);
		const keep = new Set(allowed);
		let target = globalThis;
		while (target !== null && target !== Object.prototype) {
			for (const key of Reflect.ownKeys(target)) {
				if (typeof key !== "string" || keep.has(key)) continue;
				try { delete target[key]; } catch {}
			}
			target = Object.getPrototypeOf(target);
		}
		const message = (error) => { try { return String(error instanceof Error ? error.message : error).slice(0, 1000); } catch { return "No message."; } };
		return async (body) => {
			let value;
			try { value = await body(tools, ToolError); }
			catch (error) { return { ok: false, problem: { kind: "error", message: message(error) } }; }
			let text;
			try { text = stringify(value); }
			catch (error) { return { ok: false, problem: { kind: "error", message: "The result is not JSON: " + message(error) } }; }
			if (text === undefined) text = "null";
			if (encoder.encode(text).length > maxResult) return { ok: false, problem: { kind: "result", message: "The result is over " + maxResult + " bytes." } };
			return { ok: true, result: text };
		};
	})`).runInContext(context);
	const execute = prepare(request.allowed, request.names, request.resultBytes);
	const destructured =
		request.names.length > 0
			? `const { ${request.names.join(", ")} } = __aforaTools;\n`
			: "";
	let body;
	try {
		body = new vm.Script(
			`(async function (__aforaTools, ToolError) {\n"use strict";\n${destructured}{\n${request.code}\n}\n})`,
		).runInContext(context);
	} catch (error) {
		return {
			type: "done",
			outcome: {
				ok: false,
				problem: { kind: "error", message: String(error.message) },
			},
		};
	}
	const outcome = await execute(body);
	return { type: "done", outcome: JSON.parse(JSON.stringify(outcome)) };
}

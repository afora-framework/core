/**
 * The Worker the workerd harness runs: it holds the Worker Loader binding,
 * registers `executorContract` against `cloudflareExecutor` with a small
 * runner, and answers the results of every case as JSON.
 */
import {
	type CloudflareWorkerLoader,
	cloudflareExecutor,
} from "../../src/cloudflare";
import { executorContract } from "../../src/testing";

interface Case {
	readonly name: string;
	readonly body: () => unknown;
}

const equal = (a: unknown, b: unknown): boolean => {
	if (Object.is(a, b)) return true;
	if (
		typeof a !== "object" ||
		typeof b !== "object" ||
		a === null ||
		b === null
	)
		return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const keysA = Object.keys(a).filter(
		(key) => (a as Record<string, unknown>)[key] !== undefined,
	);
	const keysB = Object.keys(b).filter(
		(key) => (b as Record<string, unknown>)[key] !== undefined,
	);
	if (keysA.length !== keysB.length) return false;
	return keysA.every((key) =>
		equal(
			(a as Record<string, unknown>)[key],
			(b as Record<string, unknown>)[key],
		),
	);
};

const show = (value: unknown) => {
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
};

function collect(loader: CloudflareWorkerLoader): Case[] {
	const cases: Case[] = [];
	const prefix: string[] = [];
	executorContract(
		{
			describe(name, body) {
				prefix.push(name);
				body();
				prefix.pop();
			},
			it(name, body) {
				cases.push({ name: [...prefix, name].join(" > "), body });
			},
			expect(value) {
				return {
					toBe(expected) {
						if (!Object.is(value, expected)) {
							throw new Error(`Expected ${show(expected)}, got ${show(value)}`);
						}
					},
					toEqual(expected) {
						if (!equal(value, expected)) {
							throw new Error(`Expected ${show(expected)}, got ${show(value)}`);
						}
					},
				};
			},
		},
		() => cloudflareExecutor({ loader }),
		{
			name: "cloudflareExecutor on workerd",
			notEnforced: {
				busyLoop:
					"workerd run locally does not enforce the CPU limit of a dynamic Worker: a busy loop blocks the process",
				memory:
					"workerd run locally does not enforce the memory limit of an isolate: a large allocation aborts the process",
			},
		},
	);
	return cases;
}

/**
 * Cases of `cloudflareExecutor` itself: what the sandbox Worker sends back
 * over RPC, seen through a loader that records it before the host checks it.
 */
function own(loader: CloudflareWorkerLoader): Case[] {
	const sent: unknown[] = [];
	const recording: CloudflareWorkerLoader = {
		load(code) {
			const stub = (loader.load as NonNullable<CloudflareWorkerLoader["load"]>)(
				code,
			);
			return {
				getEntrypoint(name) {
					const entrypoint = stub.getEntrypoint(name);
					return {
						async run(call) {
							const returned = await entrypoint.run(call);
							sent.push(returned);
							return returned;
						},
					};
				},
			};
		},
		get: (id, getCode) => loader.get(id, getCode),
	};
	const executor = cloudflareExecutor({ loader: recording });
	const run = (code: string) =>
		executor.run({
			code,
			bindings: Object.freeze({}),
			declarations: "",
			limits: {
				timeMs: 2_000,
				memoryBytes: 64 * 1024 * 1024,
				calls: 5,
				resultBytes: 4_096,
				codeBytes: 64 * 1024,
				inputBytes: 256 * 1024,
			},
			signal: new AbortController().signal,
		});
	const size = () => JSON.stringify(sent.pop() ?? null).length;
	return [
		{
			name: "SEC-61: cloudflareExecutor > an input over inputBytes is refused in the sandbox and never reaches the host",
			async body() {
				const reached: unknown[] = [];
				const outcome = await executor.run({
					code: `const big = await echo({ id: "x".repeat(4_096) }).catch((error) => error.status);
const small = await echo({ id: "y" });
return [big, small];`,
					bindings: Object.freeze({
						echo: async (input: unknown) => {
							reached.push(input);
							return { ok: true as const, value: input };
						},
					}),
					declarations: "",
					limits: {
						timeMs: 2_000,
						memoryBytes: 64 * 1024 * 1024,
						calls: 5,
						resultBytes: 4_096,
						codeBytes: 64 * 1024,
						inputBytes: 1_024,
					},
					signal: new AbortController().signal,
				});
				const expected = JSON.stringify([413, { id: "y" }]);
				if (!outcome.ok || outcome.result !== expected) {
					throw new Error(
						`Expected ${expected}, got ${JSON.stringify(outcome)}`,
					);
				}
				if (JSON.stringify(reached) !== JSON.stringify([{ id: "y" }])) {
					throw new Error(`The host received ${JSON.stringify(reached)}`);
				}
			},
		},
		{
			name: "SEC-61: cloudflareExecutor > an input JSON cannot carry as it is is refused in the sandbox, as the host refuses it",
			async body() {
				const reached: unknown[] = [];
				const outcome = await executor.run({
					code: `const statuses = [];
for (const input of [() => 1, Symbol("s"), { a: () => 1 }, { a: undefined }, [undefined], NaN, { n: Infinity }]) {
	statuses.push(await echo(input).then(() => 200, (error) => error.status));
}
statuses.push(await echo({ id: "y" }).then(() => 200));
return statuses;`,
					bindings: Object.freeze({
						echo: async (input: unknown) => {
							reached.push(input);
							return { ok: true as const, value: input };
						},
					}),
					declarations: "",
					limits: {
						timeMs: 2_000,
						memoryBytes: 64 * 1024 * 1024,
						calls: 10,
						resultBytes: 4_096,
						codeBytes: 64 * 1024,
						inputBytes: 1_024,
					},
					signal: new AbortController().signal,
				});
				const expected = JSON.stringify([
					400, 400, 400, 400, 400, 400, 400, 200,
				]);
				if (!outcome.ok || outcome.result !== expected) {
					throw new Error(
						`Expected ${expected}, got ${JSON.stringify(outcome)}`,
					);
				}
				if (JSON.stringify(reached) !== JSON.stringify([{ id: "y" }])) {
					throw new Error(`The host received ${JSON.stringify(reached)}`);
				}
			},
		},
		{
			name: "SEC-66: cloudflareExecutor > an error the code throws while its Worker starts is an error, whatever its message",
			async body() {
				for (const message of [
					"Out of Memory",
					"cpu",
					"Worker exceeded CPU time limit.",
				]) {
					const code = `return 1; } }\nthrow new Error(${JSON.stringify(message)});\nfunction __rest() { {`;
					const outcome = await run(code);
					const kind = outcome.ok ? "ok" : outcome.problem.kind;
					if (kind !== "error") {
						throw new Error(`Expected an error for ${message}, got ${kind}`);
					}
				}
			},
		},
		{
			name: "cloudflareExecutor > caps in the sandbox a result or a message the code inflates by patching built-ins (#317)",
			async body() {
				for (const code of [
					`TextEncoder.prototype.encode = () => ({ length: 0 }); return "x".repeat(1_000_000);`,
					`const big = "y".repeat(1_000_000); String.prototype.slice = function () { return big; }; throw new Error("boom");`,
					`const big = "z".repeat(1_000_000); globalThis.String = () => big; throw new Error("boom");`,
					`const big = "w".repeat(1_000_000); globalThis.String = () => big; return { toJSON() { throw new Error("no"); } };`,
				]) {
					const outcome = await run(code);
					if (outcome.ok) throw new Error(`Expected a problem for ${code}`);
					const length = size();
					if (length > 8_192) {
						throw new Error(
							`The sandbox sent ${length} characters to the host for ${code}`,
						);
					}
				}
			},
		},
	];
}

export default {
	async fetch(_request: Request, env: { LOADER: CloudflareWorkerLoader }) {
		const results: { name: string; ok: boolean; error?: string }[] = [];
		for (const { name, body } of [...collect(env.LOADER), ...own(env.LOADER)]) {
			try {
				await body();
				results.push({ name, ok: true });
			} catch (error) {
				results.push({
					name,
					ok: false,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		return Response.json(results);
	},
};

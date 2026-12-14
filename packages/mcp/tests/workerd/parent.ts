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

export default {
	async fetch(_request: Request, env: { LOADER: CloudflareWorkerLoader }) {
		const results: { name: string; ok: boolean; error?: string }[] = [];
		for (const { name, body } of collect(env.LOADER)) {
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

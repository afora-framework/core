import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { completeSpec } from "../src/complete";
import { diffApi } from "../src/diff";
import type { CodegenOptions } from "../src/spec/types";
import { validateSpec } from "../src/validate";

// The guard of `afora diff`: every part of the versioned examples is removed,
// added and given another value, one at a time. The diff is never empty, and a
// change passes `--fail-on weaker` as `neutral` only where the list says it may.

const root = join(import.meta.dirname, "../../..");

const EXAMPLES = [
	"examples/agent-built/afora.json",
	"examples/blog/afora.json",
	"examples/interop/quickstart.afora.json",
	"examples/rental/afora.json",
	"examples/team/afora.json",
	"tests/conformance/specs/shapes.afora.json",
	"tests/conformance/specs/std.afora.json",
];

// biome-ignore lint/suspicious/noExplicitAny: specs are edited as data
type Any = any;

/** The catalogs the packages of the workspace declare. */
const CATALOG: CodegenOptions = await (async () => {
	const found: Record<string, unknown[]> = {};
	for (const file of new Bun.Glob("packages/*/package.json").scanSync(root)) {
		const { afora } = await Bun.file(join(root, file)).json();
		for (const [kind, entries] of Object.entries(afora ?? {})) {
			found[kind] = [...(found[kind] ?? []), ...(entries as unknown[])];
		}
	}
	return found as CodegenOptions;
})();
type Kind = "changed" | "removed" | "added";

interface Mutation {
	readonly kind: Kind;
	readonly path: readonly string[];
	readonly spec: Any;
}

/** Where the files are written and read from is no part of the API. */
const NOT_THE_API = /^(\$schema|output|extends)(\.|$)/;

/** What may be `neutral`, by the path of what was changed, removed or added. */
const NEUTRAL: readonly (readonly [RegExp, readonly Kind[]])[] = [
	// What only describes, and the tags of a sink.
	[/\.(description|deprecated)$/, ["changed", "removed", "added"]],
	// The errors a use case says it may throw, and exceptions.
	[/^useCases\.[^.]+\.options\.errors(\.[^.]+)?$/, ["removed", "added"]],
	[/^useCases\.DeleteDocument\.options$/, ["removed", "added"]],
	[/^exceptions(\.[^.]+)?$/, ["removed", "added"]],
	// The actions of a repository: nothing opens until an operation uses one.
	[/^repositories\.[^.]+\.actions(\.\d+)?$/, ["removed", "added"]],
	// What nothing else that runs reaches, gone or back.
	[
		/^(entities|records|blueprints|views|properties|services|repositories)(\.[^.]+)?$/,
		["removed", "added"],
	],
	[/^views\.[^.]+\.fields\.[^.]+$/, ["removed"]],
	// An operation no longer served, or a new one that asks for an access.
	[/^(useCases|commands\.[^.]+\.useCases)\.[^.]+$/, ["removed", "added"]],
	[/^outputs(\.[^.]+)?$/, ["removed", "added"]],
	[/^outputs\.[^.]+\.commands\.\d+$/, ["removed"]],
	// A check added after those there were.
	[/\.implementation\.steps\.\d+$/, ["added"]],
];

const isData = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const otherThan = (value: unknown): readonly unknown[] =>
	typeof value === "string"
		? [
				`${value}x`,
				// Optional or required, and another type.
				value.endsWith("?") ? value.slice(0, -1) : `${value}?`,
				"json",
			]
		: typeof value === "number"
			? [value + 1, value - 1]
			: typeof value === "boolean"
				? [!value]
				: [];

const completed = (spec: Any) =>
	JSON.stringify(completeSpec(spec, {}, CATALOG).spec, (_, value) =>
		isData(value) ? Object.fromEntries(Object.entries(value).sort()) : value,
	);

function* mutations(spec: Any): Generator<Mutation> {
	function* walk(node: Any, path: readonly string[]): Generator<Mutation> {
		for (const key of Object.keys(node)) {
			const at = [...path, key];
			const edited = (edit: (parent: Any) => void) => {
				const copy = structuredClone(spec);
				edit(path.reduce((parent, step) => parent[step], copy));
				return copy;
			};
			const without = edited((parent) => {
				if (Array.isArray(parent)) parent.splice(Number(key), 1);
				else delete parent[key];
			});
			yield { kind: "removed", path: at, spec: without };
			const value = node[key];
			if (isData(value) || Array.isArray(value)) yield* walk(value, at);
			else
				for (const next of otherThan(value)) {
					yield {
						kind: "changed",
						path: at,
						spec: edited((parent) => {
							parent[key] = next;
						}),
					};
				}
		}
	}
	yield* walk(spec, []);
}

describe.each(EXAMPLES)("every part of %s", (file) => {
	test("is told, and passes as neutral only where the list says", async () => {
		const spec = await Bun.file(join(root, file)).json();
		expect(validateSpec(spec, {}, CATALOG)).toEqual([]);
		const silent: string[] = [];
		const passed: string[] = [];
		let tried = 0;
		const check = (before: Any, after: Any, kind: Kind, path: string) => {
			tried++;
			const { changes } = diffApi({ value: before }, { value: after }, CATALOG);
			if (changes.length === 0) silent.push(`${kind} ${path}`);
			else if (
				changes.every(({ effect }) => effect === "neutral") &&
				!NEUTRAL.some(([at, kinds]) => at.test(path) && kinds.includes(kind))
			) {
				passed.push(`${kind} ${path}: ${changes[0]?.detail}`);
			}
		};
		for (const { kind, path, spec: other } of mutations(spec)) {
			const at = path.join(".");
			if (NOT_THE_API.test(at) || validateSpec(other, {}, CATALOG).length > 0)
				continue;
			// What the spec infers anyway, written or not, is no difference.
			if (completed(other) === completed(spec)) continue;
			check(spec, other, kind, at);
			// The other way round, what was removed is added.
			if (kind === "removed") check(other, spec, "added", at);
		}
		expect(tried).toBeGreaterThan(0);
		expect({ silent, passed }).toEqual({ silent: [], passed: [] });
	}, 120_000);
});

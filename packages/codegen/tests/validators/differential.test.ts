// Every validator `generateValidators` writes parses as the declaration of
// the generated application does: the same value, or the same issues (code,
// path, message, source), in the same order. Each fixture spec of the codegen
// tests is generated as an application and as validators, into one project;
// both parse the same values, made from the leaves of `corpus.ts` (the values
// of the Std property tests among them) by a generator with a fixed seed.
import { afterAll, describe, expect, test } from "bun:test";
import { join, posix } from "node:path";
import { recordJsonOf } from "@afora/core";
import { Kind } from "@afora/core/adapters";
import type { CodegenOptions, ResolvedSpec, Spec } from "../../src";
import { generateValidators } from "../../src/validators";
import {
	blogSpec,
	extendsContext,
	extendsSpec,
	authSpec as journalAuthSpec,
	kitchenSpec,
	quickstartSpec,
} from "../fixtures";
import { run } from "../project";
import {
	authSpec,
	libraryContext,
	librarySpec,
} from "../roundtrip/fixtures/library";
import { BOOKING_CLASS, bookingsSpec } from "../roundtrip/fixtures/bookings";
import { GREET_HANDLER, flowsSpec } from "../roundtrip/fixtures/flows";
import { SHOP_OPTIONS, shopSpec } from "../roundtrip/fixtures/shop";
import { variantSpec } from "../roundtrip/fixtures/variant";
import { type Any, buildProject, cleanProjects } from "../roundtrip/harness";
import { LEAVES, random } from "./corpus";
import { OPAQUE_FILE, validatorsSpec } from "./fixtures";

afterAll(cleanProjects);

interface Fixture {
	readonly name: string;
	readonly layouts: readonly {
		readonly root: string;
		readonly spec: Spec;
		readonly extended?: Record<string, ResolvedSpec>;
	}[];
	readonly options?: CodegenOptions;
	readonly extra?: Record<string, string>;
}

const FIXTURES: readonly Fixture[] = [
	{
		name: "validators",
		layouts: [{ root: ".", spec: validatorsSpec }],
		extra: { "src/domain/opaque.ts": OPAQUE_FILE },
	},
	{ name: "quickstart", layouts: [{ root: ".", spec: quickstartSpec }] },
	{ name: "blog", layouts: [{ root: ".", spec: blogSpec }] },
	{ name: "kitchen", layouts: [{ root: ".", spec: kitchenSpec }] },
	{
		name: "journal (extends)",
		layouts: [
			{ root: "auth", spec: journalAuthSpec },
			{ root: "journal", spec: extendsSpec, extended: extendsContext },
		],
	},
	{ name: "payments (variants)", layouts: [{ root: ".", spec: variantSpec }] },
	{
		name: "library",
		layouts: [
			{ root: "auth", spec: authSpec },
			{ root: "library", spec: librarySpec, extended: libraryContext },
		],
	},
	{
		name: "flows",
		layouts: [{ root: ".", spec: flowsSpec }],
		extra: { "src/handlers/greet.ts": GREET_HANDLER },
	},
	{
		name: "bookings",
		layouts: [{ root: ".", spec: bookingsSpec }],
		extra: { "src/handlers/booking.ts": BOOKING_CLASS },
	},
	{
		name: "shop",
		layouts: [{ root: ".", spec: shopSpec }],
		options: SHOP_OPTIONS,
	},
];

/**
 * Values past the limits: more than 100 issues (a parse keeps the first
 * 100), more than 8 errors of one schema (TypeBox keeps the first 8), and
 * many keys a blueprint does not declare.
 */
const LARGE: readonly unknown[] = [
	{ items: Array.from({ length: 150 }, () => "x"), names: [] },
	{ items: [], names: Array.from({ length: 120 }, (_, index) => index) },
	Object.fromEntries(
		Array.from({ length: 130 }, (_, index) => [`k${index}`, index]),
	),
	{
		items: Array.from({ length: 60 }, () => null),
		names: Array.from({ length: 60 }, () => " "),
	},
	{
		amount: "x",
		currency: 1,
		a: 1,
		b: 2,
		c: 3,
		d: 4,
		e: 5,
		f: 6,
		g: 7,
		h: 8,
		i: 9,
	},
];

/** How many values each validator is given, besides each leaf alone. */
const VALUES_PER_VALIDATOR = 400;

type Parse = (value: unknown) => {
	value?: unknown;
	issues?: readonly {
		code: string;
		path: readonly PropertyKey[];
		message: string;
		source: string;
	}[];
};

/** What a result says, issues as plain objects. */
const viewOf = (result: ReturnType<Parse>) =>
	result.issues
		? {
				issues: result.issues.map(({ code, path, message, source }) => ({
					code,
					path: [...path],
					message,
					source,
				})),
			}
		: { value: result.value };

const kindOf = (field: unknown) =>
	(typeof field === "object" || typeof field === "function") && field !== null
		? (field as { [Kind]?: unknown })[Kind]
		: undefined;

/** A demo value of a property, when it has one. */
function demoOf(Property: Any): unknown {
	try {
		return Property.demo().value;
	} catch {
		return undefined;
	}
}

/**
 * A value for `field` (a field of a blueprint of `@afora/core`): often one it
 * accepts (demo values, with the spaces and cases its steps take away), often
 * one it does not (a key left out or added, a value of another type, a leaf of
 * the corpus).
 */
function sample(
	field: unknown,
	next: () => number,
	valid: boolean,
	depth = 0,
): unknown {
	const leaf = () => LEAVES[Math.floor(next() * LEAVES.length)];
	if (!valid && (next() < 0.04 || depth > 6)) return leaf();
	const kind = kindOf(field);
	if (kind === "blueprint") {
		return objectOf((field as Any).properties, next, valid, depth);
	}
	if (kind === "list") {
		const { item, minItems = 0, maxItems = minItems + 3 } = field as Any;
		const length = Math.max(
			0,
			Math.floor(next() * (maxItems - minItems + 3)) + minItems - 1,
		);
		return Array.from(
			{ length: valid ? Math.min(length, maxItems) : length },
			() => sample(item, next, valid, depth + 1),
		);
	}
	if (kind === "variant") {
		const { key, variants } = field as Any;
		const tags = Object.keys(variants);
		const named = tags[Math.floor(next() * tags.length)] as string;
		const tag = valid || next() < 0.85 ? named : leaf();
		const variant = variants[named];
		const properties =
			kindOf(variant) === "blueprint"
				? variant.properties
				: (variant?.blueprint?.properties ?? {});
		return {
			[key]: tag,
			...(objectOf(properties, next, valid, depth) as object),
		};
	}
	if (kind === "record") {
		const Record = typeof field === "function" ? field : (field as Any).record;
		return objectOf((Record as Any).blueprint.properties, next, valid, depth);
	}
	// A property: its demo value, written as a person may type it, or a leaf.
	const demo = demoOf(field);
	const roll = next();
	if (
		!valid &&
		typeof demo === "object" &&
		demo !== null &&
		!Array.isArray(demo) &&
		roll < 0.15
	) {
		// An object value (money) with some of its keys on the prototype.
		const [first, ...rest] = Object.entries(demo);
		return Object.assign(
			Object.create(Object.fromEntries(first ? [first] : [])),
			Object.fromEntries(next() < 0.5 ? rest : [...rest, ["z", 1]]),
		);
	}
	if (demo !== undefined && (valid || roll < 0.55)) {
		if (typeof demo === "string" && next() < 0.4) {
			return next() < 0.5 ? `  ${demo} ` : demo.toUpperCase();
		}
		return demo;
	}
	if (!valid) return leaf();
	return (field as Any).type?.optional ? undefined : "text";
}

function objectOf(
	properties: Record<string, unknown>,
	next: () => number,
	valid: boolean,
	depth: number,
): unknown {
	const value: Record<string, unknown> = {};
	for (const [key, field] of Object.entries(properties)) {
		if (!valid && next() < 0.08) continue;
		value[key] = sample(field, next, valid, depth + 1);
	}
	if (!valid && next() < 0.08) value[`extra${Math.floor(next() * 3)}`] = 1;
	if (!valid && next() < 0.05) {
		// Some keys on the prototype, not on the object.
		const inherited: Record<string, unknown> = {};
		for (const key of Object.keys(value)) {
			if (next() < 0.5) {
				inherited[key] = value[key];
				delete value[key];
			}
		}
		return Object.assign(Object.create(inherited), value);
	}
	return value;
}

/** The validators of `fixture`, and what each is checked against. */
async function projectOf(fixture: Fixture) {
	const validatorFiles: Record<string, string> = {};
	const pairs: { root: string; names: readonly string[] }[] = [];
	for (const { root, spec, extended } of fixture.layouts) {
		const { files, validators } = generateValidators(spec, extended, {
			...fixture.options,
			dir: "src/validators",
		});
		for (const file of files) {
			validatorFiles[posix.join(root, file.path)] = file.contents;
		}
		pairs.push({ root, names: validators });
	}
	const project = await buildProject(fixture.layouts, fixture.options, {
		...fixture.extra,
		...validatorFiles,
	});
	const sides: {
		name: string;
		generated: Any;
		runtime: Any;
		field: unknown;
	}[] = [];
	for (const { root, names } of pairs) {
		const domain = project.domains[root] as Any;
		const validators = await import(
			join(project.dir, root, "src/validators/index.ts")
		);
		for (const name of names) {
			const declared = domain[name];
			const useCase =
				domain[name.replace(/Input$/, "")]?.blueprint && name.endsWith("Input")
					? domain[name.replace(/Input$/, "")].blueprint
					: domain[name.replace(/Response$/, "")]?.response &&
							name.endsWith("Response")
						? domain[name.replace(/Response$/, "")].response
						: undefined;
			const runtime =
				declared ?? useCase ?? recordJsonOf(domain[name.replace(/Json$/, "")]);
			sides.push({
				name: `${root}/${name}`,
				generated: validators[name],
				runtime,
				field: runtime,
			});
		}
	}
	return { project, sides };
}

let total = { validators: 0, values: 0, accepted: 0, rejected: 0 };

describe("generated validators parse as @afora/core (#301)", () => {
	for (const fixture of FIXTURES) {
		test(`${fixture.name}: the same value or the same issues, for every value (#301)`, async () => {
			const { sides } = await projectOf(fixture);
			expect(sides.length).toBeGreaterThan(0);
			let accepted = 0;
			let rejected = 0;
			for (const [index, side] of sides.entries()) {
				const next = random(301 + index);
				const values = [
					...LEAVES,
					...LARGE,
					...Array.from({ length: VALUES_PER_VALIDATOR }, () =>
						sample(side.field, next, next() < 0.35),
					),
				];
				for (const value of values) {
					const expected = viewOf((side.runtime.safeParse as Parse)(value));
					const actual = viewOf((side.generated.safeParse as Parse)(value));
					if (expected.issues) rejected++;
					else accepted++;
					if (!Bun.deepEquals(actual, expected, true)) {
						// The message names the validator and the value it differs on.
						expect({
							validator: side.name,
							value,
							result: actual,
						}).toStrictEqual({
							validator: side.name,
							value,
							result: expected,
						});
					}
				}
			}
			total = {
				validators: total.validators + sides.length,
				values: total.values + accepted + rejected,
				accepted: total.accepted + accepted,
				rejected: total.rejected + rejected,
			};
			expect(accepted).toBeGreaterThan(0);
			expect(rejected).toBeGreaterThan(0);
		}, 180_000);
	}

	test("the differential parsed accepted and rejected values of every fixture (#301)", () => {
		// docs/client-validators.md states these floors.
		expect(total.values).toBeGreaterThan(120_000);
		expect(total.validators).toBeGreaterThan(40);
		expect(total.accepted).toBeGreaterThan(1000);
		expect(total.rejected).toBeGreaterThan(1000);
		console.log(
			`differential: ${FIXTURES.length} fixtures, ${total.validators} validators, ${total.values} values (${total.accepted} accepted, ${total.rejected} rejected)`,
		);
	});
});

/** A client of the validators: a type error here fails `tsc`. */
const CLIENT_FILE = `import type { StandardSchemaV1 } from "@afora/core";
import { Contact, Everything, MemberJson } from "./validators";

const parsed = Contact.safeParse({ name: "Ana", email: "ana@example.com" });
if (parsed.issues) {
	const paths: readonly (readonly (string | number)[])[] = parsed.issues.map((issue) => issue.path);
	void paths;
} else {
	const email: string = parsed.value.email;
	const phone: string | undefined = parsed.value.phone;
	void email;
	void phone;
}
const member = MemberJson.safeParse({});
if (!member.issues) {
	const tags: readonly string[] | undefined = member.value.tags;
	void tags;
}
const standard: StandardSchemaV1<unknown, Everything> = Everything;
void standard;
// @ts-expect-error: a text is not a number
const wrong: number = Contact.safeParse({}).value?.name ?? 0;
void wrong;
`;

describe("generated validators type-check (#301)", () => {
	test("tsc finds nothing in the validators of the fixture spec (#301)", async () => {
		const { project } = await projectOf({
			...(FIXTURES[0] as Fixture),
			extra: {
				...(FIXTURES[0] as Fixture).extra,
				// What a client writes: the types of the values come from the validators.
				"src/client.ts": CLIENT_FILE,
			},
		});
		const tsc = await run(
			project.dir,
			"bunx",
			"tsc",
			"--noEmit",
			"-p",
			project.dir,
		);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	}, 180_000);
});

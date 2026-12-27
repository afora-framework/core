import { describe, expect, test } from "bun:test";
import type { FormulaCatalogEntry } from "../../experimental";
import {
	formulaCatalogOf,
	formulaChangesOf,
	formulaEntriesOf,
	formulaOf,
} from "../../experimental";
import {
	blueprintOf,
	enumOf,
	listOf,
	optionalOf,
	recordOf,
	recordPluginOf,
} from "../../index";
import { formulaVersionProblemOf } from "./changes";

const ROLES = ["member", "admin"] as const;
type Role = (typeof ROLES)[number];
const enumWith = (given?: Role) =>
	enumOf(ROLES, {
		name: "role",
		...(given === undefined ? {} : { default: given }),
	});

/** Every way a package declares an enum. */
const WAYS = {
	"a factory": (given?: Role) => enumWith(given),
	"a class": (given?: Role) => class Role extends enumWith(given) {},
	"a class of a class": (given?: Role) => {
		class Base extends enumWith(given) {}
		return class Role extends Base {};
	},
	"an optional class": (given?: Role) =>
		optionalOf(class Role extends enumWith(given) {}),
	"a refined class": (given?: Role) =>
		class Role extends enumWith(given).with({ description: "A role" }) {},
	"a list of a class": (given?: Role) =>
		listOf(class Role extends enumWith(given) {}),
	"a class in a blueprint": (given?: Role) =>
		blueprintOf(() => ({ held: class Role extends enumWith(given) {} })),
};

// biome-ignore lint/suspicious/noExplicitAny: each way has a type of its own
type Any = any;

const entryOf = (role: Any): FormulaCatalogEntry => {
	const Roled = recordPluginOf(
		"roled",
		class extends recordOf(blueprintOf(() => ({ role }))) {} as Any,
	);
	const roled = formulaOf("roled", {
		version: "1.0.0",
		plugins: [Roled],
	} as Any);
	const [entry] = formulaEntriesOf(formulaCatalogOf(roled as Any) as Any, {
		module: "roles",
		export: "Roles",
	});
	return JSON.parse(JSON.stringify(entry));
};

/** `entry` as a version of afora that did not tell the default of a class gave it. */
const older = (entry: FormulaCatalogEntry): FormulaCatalogEntry =>
	JSON.parse(JSON.stringify(entry), (_, value) => {
		if (typeof value !== "object" || value?.schema === undefined) return value;
		const { default: __, noDefault: ___, ...rest } = value;
		return rest;
	});

describe("the default of a key, in the data of a formula", () => {
	test.each(Object.entries(WAYS))(
		"SEC-138: another default is a change, for %s",
		(_, role) => {
			const before = entryOf(role("member"));
			const changes = formulaChangesOf(before, entryOf(role("admin")));
			expect(changes).not.toEqual([]);
			expect(changes.map(({ detail }) => detail).join()).toContain("admin");
			expect(changes.every(({ untold }) => untold === undefined)).toBe(true);
			expect(formulaChangesOf(before, entryOf(role("member")))).toEqual([]);
			// So is one that is given, or gone.
			const none = entryOf(role());
			expect(formulaChangesOf(none, before)).not.toEqual([]);
			expect(formulaChangesOf(before, none)).not.toEqual([]);
		},
	);

	test("SEC-138: another default leaves the rows readable, and says what it was", () => {
		const [change, ...more] = formulaChangesOf(
			entryOf(WAYS["a class"]("member")),
			entryOf(WAYS["a class"]("admin")),
		);
		expect(more).toEqual([]);
		expect(change).toEqual({
			kind: "key",
			name: "role",
			change: "changed",
			breaking: true,
			detail:
				'has a default of "admin" when it is left out, and had a default of "member"',
		});
	});

	test.each([
		"a class",
		"an optional class",
		"a list of a class",
		"a class in a blueprint",
	] as const)(
		"SEC-138: data that did not say the default is told as such, and as no change, for %s",
		(way) => {
			for (const given of ["member", undefined] as const) {
				const now = entryOf(WAYS[way](given));
				const changes = formulaChangesOf(older(now), now);
				expect(changes).toMatchObject([{ untold: true, breaking: false }]);
				expect(formulaVersionProblemOf(older(now), now)).toBeUndefined();
			}
		},
	);
});

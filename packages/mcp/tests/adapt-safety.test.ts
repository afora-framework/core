import { describe, expect, test } from "bun:test";
import { catalog, validateSpec } from "@afora/codegen";
import { adaptCard, mergeFragment } from "../src/adapt";
import {
	brokenSteps,
	loosened,
	losses,
	recordedSpecs,
	SYNTHETIC,
} from "./adapt-support";
import { CATALOG, isObject, pagesWithCards } from "./cards-support";

const plugins = catalog().recordPlugins;
const cards = pagesWithCards().map(({ card }) => card);
const validate = (spec: unknown) => validateSpec(spec, {}, CATALOG);

/** `spec` with one declaration put in the place of its own, as afora_spec_upsert does. */
const upserted = (
	spec: Record<string, unknown>,
	collection: string,
	name: string,
	declaration: unknown,
) => ({
	...spec,
	[collection]: {
		...(isObject(spec[collection]) ? spec[collection] : {}),
		[name]: declaration,
	},
});

describe("an adapted card loses and loosens nothing (#465)", () => {
	const specs = [...recordedSpecs(), ...SYNTHETIC];
	const adaptedTo = new Set<string>();

	test("the specs are valid, and there are enough of them (#465)", () => {
		expect(specs.length).toBeGreaterThan(SYNTHETIC.length + 10);
		for (const { name, spec } of specs) {
			expect({ name, issues: validate(spec) }).toEqual({ name, issues: [] });
		}
	});

	for (const card of cards) {
		test(`${card.id}: after a merge and after an upsert of each declaration (#465)`, () => {
			const wrong: unknown[] = [];
			for (const { name, spec } of specs) {
				const before = spec as unknown as Record<string, unknown>;
				const adapted = adaptCard(card, { spec, plugins, validate });
				if (adapted.asWritten !== undefined) {
					expect(adapted.asWritten).not.toBe("");
					expect(adapted.fragment).toEqual(card.fragment);
					continue;
				}
				adaptedTo.add(card.id);
				const check = (how: string, after: unknown) => {
					const found = [...losses(before, after), ...loosened(before, after)];
					if (found.length > 0) wrong.push({ name, how, found });
				};
				const merged = mergeFragment(
					mergeFragment(before, adapted.fragment),
					adapted.add ?? {},
				);
				check("merge", merged);
				const old = brokenSteps(before);
				const broken = brokenSteps(merged).filter((one) => !old.includes(one));
				if (broken.length > 0) wrong.push({ name, broken });
				const issues = validate(merged);
				if (issues.length > 0) wrong.push({ name, issues });
				let all = before;
				for (const [collection, value] of Object.entries(adapted.fragment)) {
					if (!isObject(value) || collection === "provider") continue;
					for (const [one, declaration] of Object.entries(value)) {
						check(
							`upsert ${one}`,
							upserted(before, collection, one, declaration),
						);
						all = upserted(all, collection, one, declaration);
					}
				}
				check("upsert of all", all);
			}
			expect(wrong).toEqual([]);
		}, 60_000);
	}

	// Last: a card that always comes back as written would pass each test above.
	test("each card takes the names of at least one spec (#465)", () => {
		expect(
			cards.map(({ id }) => id).filter((id) => !adaptedTo.has(id)),
		).toEqual([]);
	});
});

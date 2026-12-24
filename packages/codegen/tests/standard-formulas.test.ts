import { afterAll, describe, expect, test } from "bun:test";
import { StdFormulas } from "@afora/core/experimental";
import {
	deriveSpec,
	extractSpec,
	generate,
	type Spec,
	specWarnings,
	validateSpec,
} from "../src";
import {
	buildProject,
	canonical,
	cleanProjects,
	lintAndTypecheck,
} from "./roundtrip/harness";

afterAll(cleanProjects);

const names = Object.keys(StdFormulas.formulas);
const signed = { context: { userId: "subject" } };
const open = { public: true };
/** What each formula adds, and how a spec lists it. */
const GIVEN: Readonly<Record<string, readonly string[]>> = {
	publishable: ["publish", "unpublish"],
	archivable: ["archive", "unarchive"],
	taggable: ["tag", "untag"],
	ownable: [],
	authenticatable: ["register", "login", "refresh", "logout"],
	softDeletable: ["restore"],
};
const entryOf = (name: string) =>
	name === "authenticatable"
		? {
				use: name,
				token: {
					secret: { env: "JWT_SECRET" },
					refresh: { expiresIn: 3600 },
				},
			}
		: name;

/** An application of one entity with `formulas`, all of it served. */
const specWith = (formulas: readonly string[]): Spec =>
	({
		version: 1,
		name: "desk",
		provider: "inMemory",
		entities: {
			Item: {
				fields: { title: "text" },
				change: ["title"],
				formulas: formulas.map(entryOf),
			},
		},
		repositories: {
			Items: {
				entity: "Item",
				...(formulas.includes("softDeletable") ? { deletion: "soft" } : {}),
			},
		},
		commands: {
			Desk: {
				resources: {
					Items: {
						path: "/items",
						actions: ["get", "list", "update", "delete"],
						access: Object.fromEntries([
							...["get", "list"].map((name) => [name, open]),
							...(formulas.includes("ownable")
								? []
								: ["update", "delete"].map((name) => [name, signed])),
							...formulas.flatMap((name) =>
								(GIVEN[name] ?? []).map((given) => [
									given,
									formulas.includes("ownable") ? signed : open,
								]),
							),
						]),
					},
				},
			},
		},
	}) as unknown as Spec;

describe("the standard formulas in afora.json", () => {
	test("every one is known here (#655)", () => {
		expect(Object.keys(GIVEN).sort()).toEqual([...names].sort());
	});

	test.each(
		names.flatMap((one, index) =>
			[undefined, ...names.slice(index + 1)].map((other) => [one, other]),
		) as [string, string | undefined][],
	)("%s with %s is valid, and says what it gives (#655)", (one, other) => {
		const formulas = other === undefined ? [one] : [one, other];
		const spec = specWith(formulas);
		expect(validateSpec(spec)).toEqual([]);
		expect(
			specWarnings(spec).filter(({ code }) => /formula/.test(code)),
		).toEqual([]);
		const { useCases = {} } = deriveSpec(spec).spec.commands?.Desk ?? {};
		for (const name of formulas.flatMap((formula) => GIVEN[formula] ?? [])) {
			expect(Object.keys(useCases)).toContain(name);
		}
	});

	test("an application with every one is typed, runs, and is extracted back (#655)", async () => {
		const spec = specWith(names);
		const project = await buildProject([{ root: ".", spec }]);
		await lintAndTypecheck(project);
		const { App } = project.domains["."];
		const { entities, useCases } = App.describe();
		expect(
			entities.Item.formulas.map(({ name }: { name: string }) => name),
		).toEqual(names);
		expect(useCases.PublishItem.origin.formula).toBe("publishable");
		expect(useCases.CreateItem).toBeUndefined();
		const back = extractSpec(App);
		expect(canonical(back)).toEqual(canonical(spec));
		expect(generate(back)).toEqual(generate(spec));
	}, 60_000);

	test("a secret written in the options is refused (#655)", () => {
		const spec = JSON.parse(JSON.stringify(specWith(["authenticatable"])));
		spec.entities.Item.formulas[0].token.secret = "written-in-the-spec";
		const [issue] = validateSpec(spec);
		expect(issue?.code).toBe("invalid_formula_option");
		expect(issue?.path.join(".")).toBe("entities.Item.formulas.0.token");
		expect(issue?.message).not.toContain("written-in-the-spec");
	});
});

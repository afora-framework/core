import { afterAll, describe, expect, test } from "bun:test";
import { blueprintOf, entityOf } from "@afora/core";
import { formulasOf, StdFormulas } from "@afora/core/experimental";
import {
	catalog,
	deriveSpec,
	extractSpec,
	generate,
	type Spec,
	specWarnings,
	validateSpec,
} from "../src";
import {
	type Any,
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
	searchable: ["search"],
};
const entryOf = (name: string) =>
	name === "searchable"
		? { use: name, keys: ["title"] }
		: name === "authenticatable"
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

	/** What takes `owner` and `ownable` leaves alone, and why. */
	const UNGUARDED: Readonly<Record<string, string>> = {
		get: "a read",
		list: "a read",
		search: "a read",
		report: "a read",
		export: "a read",
		transferStatus: "the transfer of the caller",
		import: "refused over such an entity without `owner`, by itself (#665)",
		importRun: "as `import` (#665)",
		changePassword: "the account of the caller: its owner is its own id",
		changeEmail: "the account of the caller: its owner is its own id",
		oauthLinkStart: "the account of the caller: its owner is its own id",
		oauthLink: "the account of the caller: its owner is its own id",
		logout: "the account of the caller: its owner is its own id",
		sessionList: "the sessions of the caller: their owner key is `subject`",
		sessionRevoke: "the sessions of the caller: their owner key is `subject`",
		sessionRevokeAll:
			"the sessions of the caller: their owner key is `subject`",
		totpStart: "the second factor of the caller",
		totpConfirm: "the second factor of the caller",
		totpStop: "the second factor of the caller",
		totpRecovery: "the second factor of the caller",
	};

	test("ownable guards every standard use case that takes an owner, but for those said here (#655)", () => {
		const taking = catalog()
			.useCases.filter(({ options = [] }) => options.includes("owner"))
			.map(({ name }) => name);
		// With the record plugin of every one of them.
		const plugins = new Set(
			catalog()
				.useCases.filter(({ name }) => taking.includes(name))
				.flatMap(({ plugins }) => plugins),
		);
		const Item = entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{
				name: "Item",
				plugins: (ctx) =>
					[...plugins].map((name) => ctx[name as "publishable"]),
				formulas: (ctx) => [ctx.ownable],
			},
		);
		const guarded = Object.keys(formulasOf(Item)[0]?.operations ?? {});
		expect([...guarded, ...Object.keys(UNGUARDED)].sort()).toEqual(
			[...taking].sort(),
		);
	});

	const issuesWith = (
		change: (spec: Any) => void,
		formulas = ["ownable", "authenticatable"],
	) => {
		const spec = JSON.parse(JSON.stringify(specWith(formulas)));
		change(spec);
		return validateSpec(spec).map(
			({ code, path, message }) => `${code}@${path.join(".")} ${message}`,
		);
	};

	test("an API key written by hand without the owner is refused, with it is not (#655)", () => {
		const withRevoke = (options: object) =>
			issuesWith(
				(spec) => {
					spec.entities.Item.versioned = true;
					spec.entities.Item.plugins = ["apiKey"];
					spec.useCases = {
						Revoke: {
							generic: "apiKeyRevoke",
							repository: "Items",
							options,
							access: signed,
						},
					};
					spec.commands.Desk.useCases = { revoke: "Revoke" };
				},
				["ownable"],
			);
		expect(withRevoke({}).join()).toContain("formula_conflict@useCases.Revoke");
		expect(withRevoke({ owner: { context: "userId" } })).toEqual([]);
	});

	test("values never gives the owner that owner fills (#655)", () => {
		const withCreate = (values: object, owner: object) =>
			issuesWith(
				(spec) => {
					spec.useCases = {
						Make: {
							generic: "create",
							repository: "Items",
							options: { owner, values },
							access: signed,
						},
					};
					spec.commands.Desk.useCases = { make: "Make" };
				},
				["ownable"],
			);
		const id = "0190a000-0000-7000-8000-000000000001";
		const owner = { context: "userId", key: "ownerId" };
		expect(withCreate({ ownerId: id }, owner).join()).toContain(
			"invalid_generic_option@useCases.Make.options.values",
		);
		expect(withCreate({ title: "Untitled" }, owner)).toEqual([]);
	});

	test("what ownable keeps for the owner is never public (#655)", () => {
		const [found] = issuesWith((spec) => {
			spec.commands.Desk.resources.Items.access.register = open;
		});
		expect(found).toContain("commands.Desk.resources.Items");
		expect(found).toContain('"register"');
	});

	test("values takes no email, password nor proof of an email, and register omits the last (#655)", () => {
		for (const key of ["email", "password", "emailVerifiedAt"]) {
			const [found] = issuesWith((spec) => {
				spec.entities.Item.plugins = ["verifiable"];
				spec.entities.Item.formulas[1].values = { [key]: "not-told" };
			});
			expect(found).toStartWith(
				"invalid_formula_option@entities.Item.formulas.1.values ",
			);
			expect(found).not.toContain("not-told");
		}
		expect(
			issuesWith((spec) => {
				spec.entities.Item.plugins = ["verifiable"];
			}),
		).toEqual([]);
	});

	test("a secret written in the options is refused (#655)", () => {
		const spec = JSON.parse(JSON.stringify(specWith(["authenticatable"])));
		spec.entities.Item.formulas[0].token.secret = "written-in-the-spec";
		const [issue] = validateSpec(spec);
		expect(issue?.code).toBe("invalid_formula_option");
		expect(issue?.path.join(".")).toBe("entities.Item.formulas.0.token");
		expect(issue?.message).not.toContain("written-in-the-spec");
	});
});

describe("a key that a use case of its own sets, in afora.json", () => {
	const served = (without?: readonly string[]): Any => {
		const spec = specWith(["publishable", "archivable", "taggable"]) as Any;
		if (without !== undefined) {
			spec.entities.Item.formulas[0] = { use: "publishable", without };
		}
		const { Items } = spec.commands.Desk.resources;
		Items.actions = ["create", ...Items.actions];
		Items.access.create = signed;
		return spec;
	};

	test("SEC-121: create leaves out what publish and archive guard, as the application does", async () => {
		const spec = served();
		expect(validateSpec(spec)).toEqual([]);
		const derived = deriveSpec(spec).spec as Any;
		const { create } = derived.commands.Desk.useCases;
		expect(derived.useCases[create].options.omit).toEqual([
			"publishedAt",
			"archivedAt",
		]);
		const project = await buildProject([{ root: ".", spec }]);
		await lintAndTypecheck(project);
		const { App } = project.domains["."];
		expect(
			Object.keys(App.commands.Desk.useCases.create.blueprint.properties),
		).toEqual(["title", "tags"]);
		expect(canonical(extractSpec(App))).toEqual(canonical(spec));
	}, 60_000);

	test("SEC-121: one written by hand leaves every one out, unless the entity says so", () => {
		const byHand = (omit: readonly string[], without?: readonly string[]) => {
			const spec = served(without);
			const { Items } = spec.commands.Desk.resources;
			Items.actions = Items.actions.filter((name: string) => name !== "create");
			delete Items.access.create;
			spec.useCases = {
				WriteItem: {
					generic: "create",
					repository: "Items",
					options: { omit },
					access: signed,
				},
			};
			spec.commands.Desk.useCases = { create: "WriteItem" };
			return validateSpec(spec).map(({ code }) => code);
		};
		expect(byHand(["publishedAt"])).toEqual(["formula_conflict"]);
		expect(byHand(["archivedAt"])).toEqual(["formula_conflict"]);
		expect(byHand(["archivedAt", "publishedAt"])).toEqual([]);
		expect(byHand(["archivedAt"], ["create"])).toEqual([]);
	});
});

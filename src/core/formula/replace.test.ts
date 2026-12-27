import { describe, expect, test } from "bun:test";
import {
	type AnyFormula,
	formulaOf,
	formulasOf,
	InvalidFormula,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	Publishable,
	repositoryOf,
	resourceOf,
	useCaseOf,
} from "../../index";

const Fields = blueprintOf((ctx) => ({ title: ctx.text }));
const editor = { scopes: ["editor"] } as const;
const caller = { context: { userId: "subject" } } as const;
const actions = ["create", "findById", "update"] as const;

/** Publishes, for an editor, and answers under `item`. */
const guarded = formulaOf("guarded", {
	plugins: [Publishable],
	useCases: {
		publish: {
			plugin: "publish",
			route: { method: "post", path: "/{id}/publish" },
			access: editor,
		},
	},
});

// biome-ignore lint/suspicious/noExplicitAny: the entries of these tests are wrong on purpose
type Any = any;

/** An application with a post whose formula has what `entry` says around it. */
function blog(
	entry: Any,
	{
		useCases,
		entity,
		others = {},
		transaction = true,
		fields = Fields,
	}: Any = {},
) {
	class Post extends entityOf(fields, {
		name: "Post",
		change: ["title"],
		formulas: [{ use: guarded, ...entry }],
		...entity,
	} as never) {}
	const Posts = repositoryOf({ entity: Post, actions } as never) as Any;
	const given =
		typeof useCases === "function" ? useCases({ Post, Posts }) : useCases;
	const Desk = commandOf({
		name: "Desk",
		transaction,
		useCases: resourceOf(Posts, {
			path: "/posts",
			actions: ["create"],
			...(given === undefined ? {} : { useCases: given }),
		} as never),
	} as never) as Any;
	const app = applicationOf({
		name: "blog",
		provider: inMemoryProvider(),
		entities: { Post },
		repositories: { Posts },
		useCases: typeof others === "function" ? others(given) : others,
		commands: { Desk },
	} as never) as Any;
	return { Post, Posts, Desk, app };
}

function refusal(run: () => unknown): string {
	let error: unknown;
	try {
		run();
	} catch (thrown) {
		error = thrown;
	}
	while (error instanceof Error && !(error instanceof InvalidFormula)) {
		error = error.cause;
	}
	if (error === undefined) throw new Error("Expected InvalidFormula");
	return (error as Error).message;
}

/** `Part` with some of what it declares changed. */
const like = (Part: Any, more: object = {}, name = "MyPublish") =>
	class extends useCaseOf({
		name,
		blueprint: Part.blueprint,
		response: Part.response,
		route: Part.route,
		access: Part.access,
		errors: Part.errors,
		dependencies: Part.dependencies,
		...more,
	} as never) {
		async execute({ repository }: Any = {}): Promise<Any> {
			const { id } = this.input as { id: string };
			const item = await repository.findById(id);
			return { item: await repository.update(item.publish()) };
		}
	} as Any;

const stored = async (app: Any) => {
	const { item } = await app.commands.Desk.run("create", { title: "a" });
	return item.id as string;
};
const published = async (app: Any, id: string) =>
	(await app.repositories.Posts.findById(id)).isPublished;

describe("a use case in the place of one of a formula", () => {
	test("is served as the part, and shown as one that replaces it (#690)", async () => {
		const { app, Post } = blog({
			replace: { publish: (Part: Any) => like(Part) },
		});
		const id = await stored(app);
		await app.commands.Desk.run("publish", { id });
		expect(await published(app, id)).toBe(true);
		const { useCases, commands } = app.describe();
		expect(commands.Desk.operations.publish).toEqual({ ref: "MyPublish" });
		expect(useCases.MyPublish.origin).toMatchObject({ formula: "guarded" });
		expect(useCases.MyPublish.replaces).toEqual({ part: "publish" });
		expect(formulasOf(Post)[0]?.replace).toEqual({
			publish: { use: expect.any(String), code: true },
		});
	});

	test("with a wider access is refused, unless it is said, and then described (#690)", () => {
		const open = (Part: Any) => like(Part, { access: { public: true } });
		const message = refusal(() => blog({ replace: { publish: open } }));
		expect(message).toContain("lets more through");
		expect(message).toContain('access: {"public":true}');
		const { app } = blog({
			replace: { publish: { use: open, access: { public: true } } },
		});
		expect(app.describe().useCases.MyPublish.replaces).toEqual({
			part: "publish",
			differs: ["access"],
			wider: [expect.stringContaining("public")],
		});
		// What is said is what it has, and nothing wider.
		expect(
			refusal(() =>
				blog({ replace: { publish: { use: open, access: caller } } }),
			),
		).toContain("make the two the same");
	});

	test("an access that cannot be compared counts as wider, a narrower one does not (#690)", () => {
		const with_ = (access: object) =>
			blog({
				replace: {
					publish: { use: (Part: Any) => like(Part, { access }), access },
				},
			}).app.describe().useCases.MyPublish.replaces;
		expect(with_({ scopes: ["editor", "admin"] }).wider).toBeUndefined();
		expect(with_({ scopes: ["editor"], verified: true }).wider).toBeUndefined();
		expect(with_({ scopes: ["admin"] }).wider).toHaveLength(1);
	});

	test("another route, input or answer is refused, unless it is said (#690)", () => {
		const other = (Part: Any) =>
			like(Part, {
				route: { method: "put", path: "/posts/{id}/publish" },
				blueprint: blueprintOf((ctx) => ({ id: ctx.text, note: ctx.text })),
			});
		const message = refusal(() => blog({ replace: { publish: other } }));
		expect(message).toContain("route and input");
		expect(() =>
			blog({
				replace: { publish: { use: other, differs: ["route", "input"] } },
			}),
		).not.toThrow();
		expect(
			refusal(() =>
				blog({ replace: { publish: { use: other, differs: ["access"] } } }),
			),
		).toContain("not in differs");
	});

	test("one kept for the owner has to say that it no longer is (#690)", () => {
		const owned = formulaOf("owned", {
			operations: { publish: { owner: { key: "title", context: "userId" } } },
		});
		const of = (publish: Any) =>
			blog(
				{},
				{
					entity: {
						formulas: [{ use: guarded, replace: { publish } }, owned],
					},
				},
			);
		const context = blueprintOf((ctx) => ({ userId: ctx.text }));
		const own = (Part: Any) => like(Part, { context });
		expect(refusal(() => of(own))).toContain('differs: ["owner"]');
		const { app } = of({ use: own, differs: ["owner"] });
		expect(app.describe().useCases.MyPublish.replaces.wider).toHaveLength(1);
		// One that only has more to say of itself still runs the checks.
		expect(() =>
			of((Part: Any) => class Mine extends Part {} as Any),
		).not.toThrow();
	});

	test("a part the formula protects cannot be replaced, and says why (#690)", () => {
		const kept = formulaOf("kept", {
			plugins: [Publishable],
			keeps: { publish: { reason: "it signs the row", omittable: true } },
			useCases: { publish: { plugin: "publish", access: editor } },
		});
		const of = (entry: Any) =>
			blog({}, { entity: { formulas: [{ use: kept, ...entry }] } });
		expect(refusal(() => of({ replace: { publish: like } }))).toContain(
			"it signs the row",
		);
		expect(() => of({ without: ["publish"] })).not.toThrow();
		expect(() => of({ before: { publish: () => {} } })).not.toThrow();
		const listed = formulaOf("listed", {
			plugins: [Publishable],
			keeps: ["publish"],
			useCases: { publish: { plugin: "publish", access: editor } },
		}) as AnyFormula;
		expect(
			refusal(() =>
				blog(
					{},
					{
						entity: {
							formulas: [{ use: listed, replace: { publish: like } }],
						},
					},
				),
			),
		).toContain("does not let");
	});

	test("the standard sign in cannot be replaced (#690)", () => {
		const message = refusal(
			() =>
				class extends entityOf(Fields, {
					name: "Account",
					formulas: (ctx: Any) => [
						{
							use: ctx.authenticatable({
								token: { secret: { env: "S" }, refresh: { expiresIn: 60 } },
							}),
							replace: { login: like },
						},
					],
				} as never) {},
		);
		expect(message).toContain("in the same time");
	});

	test("what is no use case, is left out, or has a hook too is refused (#690)", () => {
		const f = () => {};
		for (const [entry, said] of [
			[{ replace: { nope: like } }, "not a use case of the formula"],
			[{ replace: { publish: like }, without: ["publish"] }, "one of the two"],
			[
				{ replace: { publish: like }, before: { publish: f } },
				"do it in that one",
			],
			[{ replace: { publish: 1 } }, "must be a use case"],
			[{ replace: { publish: "Mine" } }, "give it to resourceOf"],
			[{ replace: { publish: f } }, "must be a use case class"],
			[{ around: {} }, 'not "around"'],
		] as const) {
			expect(refusal(() => blog(entry))).toContain(said);
		}
	});

	test("a class of its own module is named, and resourceOf has it (#690)", async () => {
		const { app } = blog(
			{ replace: { publish: "Mine" } },
			{
				useCases: ({ Posts }: Any) => ({
					Mine: like({
						blueprint: blueprintOf((ctx) => ({ id: ctx.id })),
						response: blueprintOf(() => ({ item: Posts.entity })),
						route: { method: "post", path: "/posts/{id}/publish" },
						access: editor,
						errors: [],
						dependencies: { repository: Posts },
					}),
				}),
				entity: {
					formulas: [
						{
							use: guarded,
							replace: { publish: { use: "Mine", differs: ["errors"] } },
						},
					],
				},
			},
		);
		const id = await stored(app);
		await app.commands.Desk.run("publish", { id });
		expect(await published(app, id)).toBe(true);
		expect(
			refusal(() => blog({}, { useCases: { Stray: () => {} } })),
		).toContain('"Stray"');
	});
});

describe("what runs around a use case of a formula", () => {
	test("before that throws stops it, and it never writes (#690)", async () => {
		const seen: Any[] = [];
		const { app, Post } = blog({
			before: {
				publish: (call: Any) => {
					seen.push(call);
					throw new Error("closed");
				},
			},
		});
		const id = await stored(app);
		await expect(app.commands.Desk.run("publish", { id })).rejects.toThrow(
			"closed",
		);
		expect(await published(app, id)).toBe(false);
		expect(seen[0].input).toEqual({ id });
		expect(Object.isFrozen(seen[0].input)).toBe(true);
		expect(formulasOf(Post)[0]?.before).toEqual({
			publish: { use: "publish", code: true },
		});
		// Its input was not valid: nothing ran.
		await expect(app.commands.Desk.run("publish", { id: 1 })).rejects.toThrow();
		expect(seen).toHaveLength(1);
	});

	test("after runs in the transaction of the command, which it can take back (#690)", async () => {
		const answers: Any[] = [];
		let fail = true;
		const { app } = blog({
			after: {
				publish: ({ result }: Any) => {
					answers.push(result);
					if (fail) throw new Error("no room");
				},
			},
		});
		const id = await stored(app);
		await expect(app.commands.Desk.run("publish", { id })).rejects.toThrow(
			"no room",
		);
		expect(answers[0].item).toMatchObject({ id, title: "a" });
		expect(answers[0].item.publishedAt).toBeString();
		expect(await published(app, id)).toBe(false);
		fail = false;
		await app.commands.Desk.run("publish", { id });
		expect(await published(app, id)).toBe(true);
	});

	test("neither changes the input, and what they return is not read (#690)", async () => {
		const { app } = blog({
			before: { publish: () => ({ id: "another" }) },
			after: { publish: () => ({ item: null }) },
		});
		const id = await stored(app);
		const { item } = await app.commands.Desk.run("publish", { id });
		expect(item.id).toBe(id);
	});

	test("before runs once the owner is known, and not for anybody else (#690)", async () => {
		let ran = 0;
		const owned = formulaOf("owned", {
			operations: { publish: { owner: { key: "title", context: "userId" } } },
		});
		const { app } = blog(
			{},
			{
				entity: {
					formulas: [
						{ use: guarded, before: { publish: () => void ran++ } },
						owned,
					],
				},
			},
		);
		const id = await stored(app);
		await expect(
			app.commands.Desk.run("publish", { id }, { context: { userId: "b" } }),
		).rejects.toThrow();
		expect(ran).toBe(0);
		await app.commands.Desk.run(
			"publish",
			{ id },
			{ context: { userId: "a" } },
		);
		expect(ran).toBe(1);
	});

	test("a use case is called with the keys it takes, in the same transaction (#690)", async () => {
		const log: Any[] = [];
		class Audit extends useCaseOf({
			name: "Audit",
			blueprint: blueprintOf((ctx) => ({ id: ctx.id, title: ctx.text })),
			response: blueprintOf(() => ({})),
		} as never) {
			async execute(): Promise<Any> {
				log.push(this.input);
				return {};
			}
		}
		const { app, Post } = blog(
			{ after: { publish: Audit } },
			{ others: { Audit } },
		);
		const id = await stored(app);
		await app.commands.Desk.run("publish", { id });
		expect(log).toEqual([{ id, title: "a" }]);
		expect(formulasOf(Post)[0]?.after).toEqual({ publish: { use: "Audit" } });
		class Lost extends useCaseOf({
			name: "Lost",
			blueprint: blueprintOf((ctx) => ({ reason: ctx.text })),
			response: blueprintOf(() => ({})),
		} as never) {
			async execute(): Promise<Any> {
				return {};
			}
		}
		expect(refusal(() => blog({ before: { publish: Lost } }))).toContain(
			'takes "reason"',
		);
	});

	test("a sensitive value is masked, or refused, unless they say why (#690)", async () => {
		const secret = {
			fields: blueprintOf((ctx) => ({ title: ctx.text, code: ctx.text })),
			entity: { sensitive: ["code"] },
		};
		let seen: Any;
		const run = async (after: Any) => {
			const { app, Post } = blog({ after: { publish: after } }, secret);
			const { item } = await app.commands.Desk.run("create", {
				title: "a",
				code: "k-1",
			});
			await app.commands.Desk.run("publish", { id: item.id });
			return Post;
		};
		await run((call: Any) => {
			seen = call;
		});
		expect(JSON.stringify(seen)).not.toContain("k-1");
		class Audit extends useCaseOf({
			name: "Audit",
			blueprint: blueprintOf((ctx) => ({ code: ctx.text })),
			response: blueprintOf(() => ({})),
		} as never) {
			async execute(): Promise<Any> {
				seen = this.input;
				return {};
			}
		}
		const given = { ...secret, others: { Audit } };
		expect(refusal(() => blog({ after: { publish: Audit } }, given))).toContain(
			"sensitive",
		);
		const { app, Post } = blog(
			{
				after: { publish: { use: Audit, sensitive: { code: "It is sent." } } },
			},
			given,
		);
		const { item } = await app.commands.Desk.run("create", {
			title: "a",
			code: "k-1",
		});
		await app.commands.Desk.run("publish", { id: item.id });
		expect(seen).toEqual({ code: "k-1" });
		expect(formulasOf(Post)[0]?.after?.publish?.sensitive).toEqual({
			code: "It is sent.",
		});
	});
});

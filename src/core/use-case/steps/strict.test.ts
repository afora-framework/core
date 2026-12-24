import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	environmentOf,
	inMemoryProvider,
	repositoryOf,
	type StepReferencesOf,
	type StepReferenceType,
	type StepValueCheck,
	useCaseOf,
} from "../../../index";
import {
	Empty,
	hashPassword,
	InvalidCredentials,
	User,
	UserAlreadyExists,
	usersRepository,
} from "./steps.fixtures";

/** `strictSteps`: the references and values of the steps are checked by TypeScript. */
const Address = blueprintOf((ctx) => ({ zip: ctx.string }));
const SignUp = blueprintOf((ctx) => ({
	name: ctx.string,
	email: ctx.email,
	plainPassword: ctx.string,
	age: ctx.integer,
	address: Address,
	tags: ctx.list.string,
}));
const Tenant = blueprintOf((ctx) => ({ tenant: ctx.string }));
const Mail = environmentOf(
	blueprintOf((ctx) => ({ FROM: ctx.string, RETRIES: ctx.integer })),
	{ source: () => ({ FROM: "no-reply", RETRIES: "3" }) },
);
const Users = usersRepository();
const greet = (name: string, zip: string) => `${name}@${zip}`;

class Greeting extends useCaseOf({
	name: "Greeting",
	blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
	response: blueprintOf((ctx) => ({ text: ctx.string })),
	strictSteps: true,
	steps: [{ return: { text: "$input.name" } }],
}) {}

class Register extends useCaseOf({
	name: "Register",
	blueprint: SignUp,
	response: blueprintOf((ctx) => ({
		user: User,
		greeting: ctx.string,
		hello: ctx.string,
		from: ctx.string,
	})),
	context: Tenant,
	dependencies: { users: Users, mail: Mail, greeting: Greeting },
	errors: [UserAlreadyExists, InvalidCredentials],
	strictSteps: true,
	steps: [
		{ find: "users.findByEmail", args: ["$input.email"], as: "existing" },
		{ ensure: "absent", value: "$existing.email", error: UserAlreadyExists },
		{
			run: "hash",
			fn: hashPassword,
			args: ["$input.plainPassword"],
			as: "hash",
		},
		{
			build: User,
			values: { name: "$input.name", email: "$input.email", password: "$hash" },
			as: "user",
		},
		{ change: "$user", key: "name", value: "$context.tenant", as: "renamed" },
		{ create: "users", value: "$renamed", as: "saved" },
		{ find: "users.findById", args: ["$saved.id"], as: "found" },
		{ ensure: "exists", value: "$found", error: InvalidCredentials },
		{
			invoke: "$found",
			method: "greet",
			args: ["$input.address.zip"],
			as: "hello",
		},
		{
			run: "greet",
			fn: greet,
			args: ["$found.name", "$input.tags.0"],
			as: "greeting",
		},
		{ call: "greeting", input: { name: "$hello" }, as: "called" },
		{
			return: {
				user: "$saved",
				greeting: "$called.text",
				hello: "$hello",
				from: "$env.mail.FROM",
			},
		},
	],
}) {}

describe("strictSteps", () => {
	test("strict steps run as the others", async () => {
		const result = await new Register(
			{
				name: "Ana",
				email: "ana@example.com",
				plainPassword: "p",
				age: 30,
				address: { zip: "01000" },
				tags: ["a"],
			},
			{ context: { tenant: "Acme" } },
		).execute();
		expect(result.user.name).toBe("Acme");
		expect(result.hello).toBe("01000, Acme");
		expect(result.greeting).toBe("01000, Acme");
		expect(result.from).toBe("no-reply");
	});

	test("the length of a list is a number, at run time and in the types", async () => {
		class Count extends useCaseOf({
			name: "Count",
			blueprint: blueprintOf((ctx) => ({ tags: ctx.list.string })),
			response: blueprintOf((ctx) => ({ total: ctx.integer })),
			strictSteps: true,
			steps: [{ return: { total: "$input.tags.length" } }],
		}) {}
		expect(await new Count({ tags: ["a", "b"] }).execute()).toEqual({
			total: 2,
		});
		type Scope = { readonly input: { readonly tags: string[] } };
		const total: StepReferenceType<Scope, "$input.tags.length"> = 2;
		// @ts-expect-error: the length is a number
		const text: StepReferenceType<Scope, "$input.tags.length"> = "2";
		expect([total, text as unknown]).toEqual([2, "2"]);
	});

	test("strictSteps must be a boolean", () => {
		expect(() =>
			useCaseOf({
				name: "Case",
				blueprint: Empty,
				response: Empty,
				strictSteps: "yes" as never,
				steps: [{ return: {} }],
			}),
		).toThrow("Expected strictSteps to be a boolean.");
	});

	test("references are typed from the scope", () => {
		type Scope = {
			readonly input: { readonly name: string; readonly tags: string[] };
			readonly saved: User;
			readonly maybe: User | undefined;
		};
		const name: StepReferenceType<Scope, "$input.name"> = "Ana";
		const tag: StepReferenceType<Scope, "$input.tags.0"> = "a";
		const email: StepReferenceType<Scope, "$maybe.email"> = undefined;
		// @ts-expect-error: "nope" is not a key of the input
		const nope: StepReferenceType<Scope, "$input.nope"> = "x";
		const strings: StepReferencesOf<Scope, string>[] = [
			"$input.name",
			"$saved.email",
			"$saved.id",
		];
		// @ts-expect-error: a method is not a path of a record
		const method: StepReferencesOf<Scope> = "$saved.greet";
		expect([name, tag, email, nope, strings, method]).toHaveLength(6);
	});

	test("a run whose function has a parameter after the args takes what is added there (#610)", async () => {
		const label = (title: string, loud = false) =>
			loud ? title.toUpperCase() : title;
		const withOptions = (title: string, _options?: { loud?: boolean }) => title;
		const withRest = (...titles: string[]) => titles.join();
		const inTenant = (
			title: string,
			{ context }: { context: { tenant: string } },
		) => `${title}@${context.tenant}`;
		const base = {
			blueprint: SignUp,
			response: blueprintOf((ctx) => ({ text: ctx.string })),
			context: Tenant,
			strictSteps: true,
		} as const;
		const sizeOf = (_title: string, extra: Record<string, unknown>) =>
			Object.keys(extra).length;
		const args = ["$input.name"] as const;
		class Right extends useCaseOf({
			...base,
			name: "Right",
			steps: [
				{ run: "tenant", fn: inTenant, args: ["$input.name"], as: "a" },
				{ run: "label", fn: label, args: ["$a", true], as: "b" },
				{ run: "wrapped", fn: (text: string) => label(text), args: ["$b"] },
				{ run: "size", fn: sizeOf, args: ["$b"] },
				{ run: "all", fn: (...all: unknown[]) => all.length, args: ["$b"] },
				{ return: { text: "$b" } },
			],
		}) {}
		const { text } = await new Right(
			{
				name: "Ana",
				email: "ana@example.com",
				plainPassword: "secret",
				age: 30,
				address: { zip: "1" },
				tags: [],
			},
			{ context: { tenant: "acme" } },
		).execute();
		expect(text).toBe("ANA@ACME");
		// Declared, not called.
		const declare = () =>
			useCaseOf({
				...base,
				name: "Wrong",
				steps: [
					// @ts-expect-error: loud would get { context, dependencies }
					{ run: "label", fn: label, args },
					// @ts-expect-error: and so would the options, which share no key with it
					{ run: "options", fn: withOptions, args: ["$input.name"] },
					// @ts-expect-error: and the rest
					{ run: "rest", fn: withRest, args: ["$input.name"] },
					// @ts-expect-error: and a parameter with no arg
					{ run: "greet", fn: greet, args: ["$input.name"] },
					{ return: { text: "$input.name" } },
				],
			});
		expect(declare).toBeFunction();
	});

	test("TypeScript rejects wrong references, args and values", () => {
		// Declared, not called: the runtime would reject some of them too.
		const declare = () => [
			useCaseOf({
				name: "Paths",
				blueprint: SignUp,
				response: Empty,
				dependencies: { users: Users, mail: Mail },
				strictSteps: true,
				steps: [
					// @ts-expect-error: no such key in the input
					{ find: "users.findByEmail", args: ["$input.emial"], as: "a" },
					// @ts-expect-error: no such key in a nested blueprint
					{ run: "g", fn: greet, args: ["$input.name", "$input.address.zipp"] },
					// @ts-expect-error: bound by a later step
					{ ensure: "exists", value: "$later", error: UserAlreadyExists },
					// @ts-expect-error: no such key in the result of an earlier step
					{ ensure: "exists", value: "$a.nope", error: UserAlreadyExists },
					{
						ensure: "exists",
						// @ts-expect-error: no context declared
						value: "$context.tenant",
						error: UserAlreadyExists,
					},
					{
						ensure: "exists",
						// @ts-expect-error: no such variable
						value: "$env.mail.NOPE",
						error: UserAlreadyExists,
					},
					{
						run: "later",
						fn: greet,
						args: ["$env.mail.FROM", "$input.name"],
						as: "later",
					},
					{ return: {} },
				],
			}),
			useCaseOf({
				name: "Args",
				blueprint: SignUp,
				response: Empty,
				dependencies: { users: Users },
				strictSteps: true,
				steps: [
					// @ts-expect-error: findByEmail takes a string
					{ find: "users.findByEmail", args: ["$input.age"], as: "a" },
					// @ts-expect-error: greet takes strings
					{ run: "g", fn: greet, args: ["$input.name", 1] },
					{
						build: User,
						values: { name: "a", email: "a@b.co", password: "p" },
						as: "u",
					},
					// @ts-expect-error: matches takes a string
					{ invoke: "$u", method: "matches", args: ["$input.age"], as: "ok" },
					// @ts-expect-error: not a method of User
					{ invoke: "$u", method: "nope", as: "x" },
					// @ts-expect-error: email is not a change key of User
					{ change: "$u", key: "email", value: "$input.email" },
					// @ts-expect-error: name takes a string
					{ change: "$u", key: "name", value: "$input.age" },
					{ return: {} },
				],
			}),
			useCaseOf({
				name: "Values",
				blueprint: SignUp,
				response: Empty,
				dependencies: { register: Greeting },
				strictSteps: true,
				steps: [
					{
						build: User,
						// @ts-expect-error: User has no key "nope"
						values: { name: "a", email: "a@b.co", password: "p", nope: 1 },
						as: "a",
					},
					{
						build: User,
						// @ts-expect-error: password is missing
						values: { name: "a", email: "a@b.co" },
						as: "b",
					},
					{
						build: User,
						// @ts-expect-error: name is a string
						values: { name: "$input.age", email: "a@b.co", password: "p" },
						as: "c",
					},
					// @ts-expect-error: the input of Greeting is { name: string }
					{ call: "register", input: { name: 1 } },
					{ return: {} },
				],
			}),
			useCaseOf({
				name: "QueryOptions",
				blueprint: SignUp,
				response: Empty,
				dependencies: { users: Users },
				strictSteps: true,
				steps: [
					// @ts-expect-error: email is a field, not a query option
					{ find: "users.count", args: [{ email: "$input.email" }], as: "c1" },
					{
						find: "users.findMany",
						// @ts-expect-error: email is a field, not a query option
						args: [{ email: "$input.email" }],
						as: "m1",
					},
					{
						find: "users.exists",
						// @ts-expect-error: email is a field, not a query option
						args: [{ email: "$input.email" }],
						as: "e1",
					},
					{
						find: "users.count",
						args: [{ where: { email: "$input.email" } }],
						as: "c2",
					},
					{ return: {} },
				],
			}),
		];
		expect(typeof declare).toBe("function");
	});

	test("TypeScript checks the return against the response", () => {
		const Response = blueprintOf((ctx) => ({ user: User, label: ctx.string }));
		const declare = () => [
			useCaseOf({
				name: "Right",
				blueprint: SignUp,
				response: Response,
				dependencies: { users: Users },
				strictSteps: true,
				steps: [
					{ find: "users.findByEmail", args: ["$input.email"], as: "found" },
					{ ensure: "exists", value: "$found", error: UserAlreadyExists },
					{ return: { user: "$found", label: "$input.name" } },
				],
				errors: [UserAlreadyExists],
			}),
			useCaseOf({
				name: "WrongType",
				blueprint: SignUp,
				response: Response,
				strictSteps: true,
				steps: [
					// @ts-expect-error: user is a User, not a string
					{ return: { user: "$input.name", label: "$input.name" } },
				],
			}),
			useCaseOf({
				name: "MissingKey",
				blueprint: SignUp,
				response: Response,
				strictSteps: true,
				steps: [
					// @ts-expect-error: label is missing
					{ return: { user: { name: "a", email: "a@b.co", password: "p" } } },
				],
			}),
			useCaseOf({
				name: "MaybeUndefined",
				blueprint: SignUp,
				response: Response,
				dependencies: { users: Users },
				strictSteps: true,
				steps: [
					{ find: "users.findByEmail", args: ["$input.email"], as: "found" },
					// @ts-expect-error: found may be undefined without an ensure
					{ return: { user: "$found", label: "$input.name" } },
				],
			}),
		];
		expect(typeof declare).toBe("function");
	});

	test("a wrong value names the type taken, and a hint when it may be undefined", () => {
		type Scope = {
			readonly input: { readonly name: string };
			readonly found: { readonly email: string } | undefined;
		};
		// No reference fits a number: the error names number, not never.
		expectTypeOf<
			StepValueCheck<"$input.name", number, Scope>
		>().toEqualTypeOf<number>();
		expectTypeOf<StepValueCheck<"$found.email", string, Scope>>().toEqualTypeOf<
			"$input.name" | "$found.email may be undefined: ensure it exists first"
		>();
		expectTypeOf<
			StepValueCheck<"$input.name", string, Scope>
		>().toEqualTypeOf<"$input.name">();
	});

	const Rename = blueprintOf((ctx) => ({ nickname: ctx.optional.string }));
	const built = {
		build: User,
		values: { name: "Ana", email: "a@b.co", password: "p" },
		as: "u",
	} as const;

	test("a change with ifPresent takes an optional input under strictSteps (#428)", () => {
		const declared = useCaseOf({
			name: "RenameIfPresent",
			blueprint: Rename,
			response: Empty,
			strictSteps: true,
			steps: [
				built,
				{
					change: "$u",
					key: "name",
					value: "$input.nickname",
					ifPresent: true,
				},
				{ return: {} },
			],
		});
		expect(typeof declared).toBe("function");
	});

	test("a change without ifPresent still rejects an optional input (#428)", () => {
		const declared = useCaseOf({
			name: "RenameAlways",
			blueprint: Rename,
			response: Empty,
			strictSteps: true,
			steps: [
				built,
				// @ts-expect-error: nickname may be undefined without ifPresent
				{ change: "$u", key: "name", value: "$input.nickname" },
				{ return: {} },
			],
		});
		expect(typeof declared).toBe("function");
		type Scope = {
			readonly input: { readonly name: string; readonly nickname?: string };
		};
		expectTypeOf<
			StepValueCheck<"$input.nickname", string, Scope>
		>().toEqualTypeOf<
			"$input.name" | "$input.nickname may be undefined: ensure it exists first"
		>();
	});

	test("ifPresent: false keeps an optional input rejected (#428)", () => {
		const declared = useCaseOf({
			name: "RenameNotIfPresent",
			blueprint: Rename,
			response: Empty,
			strictSteps: true,
			steps: [
				built,
				{
					change: "$u",
					key: "name",
					// @ts-expect-error: ifPresent is false, so the value must be a string
					value: "$input.nickname",
					ifPresent: false,
				},
				{ return: {} },
			],
		});
		expect(typeof declared).toBe("function");
	});

	test("strictSteps accepts ensure lessThan with references in value and other (#426)", () => {
		const declared = useCaseOf({
			name: "Guard",
			blueprint: SignUp,
			response: Empty,
			dependencies: { users: Users },
			errors: [UserAlreadyExists],
			strictSteps: true,
			steps: [
				{ find: "users.count", as: "total" },
				{
					ensure: "lessThan",
					value: "$total",
					other: "$input.age",
					error: UserAlreadyExists,
				},
				{
					ensure: "atLeast",
					value: "$input.age",
					other: 18,
					error: UserAlreadyExists,
				},
				{ return: {} },
			],
		});
		expect(typeof declared).toBe("function");
	});

	test("the id of an owner is taken where a step looks up or parses an id (#610)", async () => {
		class Doc extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{
				plugins: (ctx) => [ctx.ownable],
			},
		) {}
		const Docs = repositoryOf({
			entity: Doc,
			actions: ["findById", "create"],
			provider: inMemoryProvider(),
		});
		const text = (value: string) => value;
		const Asked = blueprintOf((ctx) => ({ id: ctx.string }));
		class OwnerOf extends useCaseOf({
			name: "OwnerOf",
			blueprint: Asked,
			response: blueprintOf((ctx) => ({ ownerId: ctx.string })),
			dependencies: { docs: Docs, users: Users },
			errors: [InvalidCredentials],
			strictSteps: true,
			steps: [
				{ find: "docs.findById", args: ["$input.id"], as: "doc" },
				{ ensure: "exists", value: "$doc", error: InvalidCredentials },
				{ find: "users.findById", args: ["$doc.ownerId"], as: "owner" },
				{ return: { ownerId: "$doc.ownerId" } },
			],
		}) {}
		const stored = await Docs.create(new Doc({ title: "a", ownerId: "ana" }));
		expect(await new OwnerOf({ id: stored.id }).execute()).toEqual({
			ownerId: "ana",
		});
		// A number, the id of another strategy, is refused where a text is parsed.
		const other = await Docs.create(new Doc({ title: "a", ownerId: 7 }));
		await expect(new OwnerOf({ id: other.id }).execute()).rejects.toThrow();
		useCaseOf({
			name: "Functions",
			blueprint: Asked,
			response: Empty,
			dependencies: { docs: Docs, users: Users },
			errors: [InvalidCredentials],
			strictSteps: true,
			steps: [
				{ find: "docs.findById", args: ["$input.id"], as: "doc" },
				// @ts-expect-error: doc may be undefined without an ensure
				{ find: "users.findById", args: ["$doc.ownerId"], as: "early" },
				{ ensure: "exists", value: "$doc", error: InvalidCredentials },
				// @ts-expect-error: a function gets the value as it is, which may be a number
				{ run: "text", fn: text, args: ["$doc.ownerId"], as: "read" },
				{ return: {} },
			],
		});
	});

	test("without strictSteps, references are checked only at declaration", () => {
		const declare = () =>
			useCaseOf({
				name: "Loose",
				blueprint: SignUp,
				response: Empty,
				steps: [{ return: "$input.address.zipp" }],
			});
		expect(declare).toThrow('names "zipp"');
	});
});

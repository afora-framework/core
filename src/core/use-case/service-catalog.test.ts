import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	type ApplicationDescription,
	type ServiceDescription,
	serviceFactoryOf,
} from "../../adapters";
import { serviceWithMethodsOf } from "../../experimental";
import {
	applicationOf,
	InvalidUseCaseDeclaration,
	type ServiceFactory,
	type ServiceScope,
} from "../../index";
import { silentLogger } from "../logger/logger";

interface Mailer {
	send(to: string): void;
	readonly sent: readonly string[];
}

/** A builder of the catalog: what `--services` names as `memoryMail`. */
function memoryMail(options: { from?: string } = {}): ServiceFactory<Mailer> {
	return serviceFactoryOf({
		name: "memoryMail",
		options,
		create: () => {
			const sent: string[] = [];
			return { send: (to) => void sent.push(to), sent };
		},
	});
}

const scope: ServiceScope = {
	name: "mail",
	context: undefined,
	principal: undefined,
	native: undefined,
	logger: silentLogger,
	environment: () => {
		throw new Error("no environment");
	},
};

describe("serviceFactoryOf (#313)", () => {
	test("gives a factory that makes the value of create, typed by it (#313)", async () => {
		const factory = memoryMail({ from: "a@b.co" });
		expectTypeOf(factory).toEqualTypeOf<ServiceFactory<Mailer>>();
		const mailer = (await factory(scope)) as Mailer;
		mailer.send("x@y.co");
		expect(mailer.sent).toEqual(["x@y.co"]);
	});

	test("describe() reports a catalog service by its use and options (#313)", () => {
		const App = applicationOf({
			name: "mailing",
			services: {
				mail: memoryMail({ from: "a@b.co" }),
				plain: memoryMail(),
				cache: () => new Map<string, string>(),
			},
		});
		const { services } = App.describe();
		expect(services).toEqual({
			mail: {
				from: "mailing",
				kind: "catalog",
				use: "memoryMail",
				options: { from: "a@b.co" },
			},
			plain: {
				from: "mailing",
				kind: "catalog",
				use: "memoryMail",
				options: {},
			},
			cache: { from: "mailing" },
		});
		expectTypeOf<
			NonNullable<ApplicationDescription["services"]>[string]
		>().toEqualTypeOf<ServiceDescription>();
	});

	test("an extending application keeps the description and the origin (#313)", () => {
		const Base = applicationOf({
			name: "base",
			services: { mail: memoryMail({ from: "a@b.co" }) },
		});
		const Child = applicationOf({ name: "child", extends: [Base] });
		expect(Child.describe().services?.mail).toEqual({
			from: "base",
			kind: "catalog",
			use: "memoryMail",
			options: { from: "a@b.co" },
		});
	});

	test("the options are a frozen copy of the JSON given (#313)", () => {
		const given = { from: "a@b.co" };
		const App = applicationOf({
			name: "frozen",
			services: { mail: memoryMail(given) },
		});
		given.from = "changed@b.co";
		const mail = App.describe().services?.mail;
		expect(mail).toMatchObject({ options: { from: "a@b.co" } });
		expect(
			Object.isFrozen((mail as { options: object } | undefined)?.options),
		).toBe(true);
	});

	test("refuses a name that is not an identifier, options that are not a JSON object and a create that is not a function (#313)", () => {
		const create = () => ({});
		for (const settings of [
			{ name: "memory-mail", create },
			{ name: "", create },
			{ name: "memoryMail", options: [] as never, create },
			{ name: "memoryMail", options: { at: new Date() } as never, create },
			{ name: "memoryMail", options: { n: Number.NaN }, create },
			{ name: "memoryMail", create: "nope" as never },
		]) {
			expect(() => serviceFactoryOf(settings)).toThrow(
				InvalidUseCaseDeclaration,
			);
		}
	});

	test("create gets the frozen copy of the options, so defaults merged inside it never reach describe() (#313)", async () => {
		interface SmtpOptions {
			host: string;
			port?: number;
		}
		const seen: Readonly<SmtpOptions>[] = [];
		const smtpMail = (options: SmtpOptions) =>
			serviceFactoryOf({
				name: "smtpMail",
				options,
				create: (_scope, given) => {
					expectTypeOf(given).toEqualTypeOf<Readonly<SmtpOptions>>();
					seen.push(given);
					// A default applied inside create, not merged into the options.
					return { host: given.host, port: given.port ?? 587 };
				},
			});
		const given = { host: "smtp.example.com" };
		const App = applicationOf({
			name: "smtp",
			services: { mail: smtpMail(given) },
		});
		given.host = "changed.example.com";
		const made = await smtpMail({ host: "smtp.example.com" })(scope);
		expect(made).toEqual({ host: "smtp.example.com", port: 587 });
		expect(App.describe().services?.mail).toEqual({
			from: "smtp",
			kind: "catalog",
			use: "smtpMail",
			options: { host: "smtp.example.com" },
		});
		const factory = App.describe().services?.mail;
		const bound = smtpMail(given);
		await bound(scope);
		const last = seen.at(-1) as Readonly<SmtpOptions>;
		expect(Object.isFrozen(last)).toBe(true);
		expect(last).toEqual({ host: "changed.example.com" });
		expect(factory).toMatchObject({ options: { host: "smtp.example.com" } });
	});

	test("drops option keys whose value is undefined, as JSON.stringify does (#313)", () => {
		const App = applicationOf({
			name: "loose",
			services: {
				mail: serviceFactoryOf({
					name: "memoryMail",
					options: { from: undefined, nested: { a: 1, b: undefined } },
					create: () => ({}),
				}),
			},
		});
		expect(App.describe().services?.mail).toMatchObject({
			options: { nested: { a: 1 } },
		});
		expect(
			Object.keys(
				(App.describe().services?.mail as { options: object } | undefined)
					?.options ?? {},
			),
		).toEqual(["nested"]);
	});
});

describe("serviceWithMethodsOf (#356)", () => {
	const make = () => ({
		index: (title: string) => title,
		remove: async (_id: string, _hard?: boolean) => {},
	});

	test("serviceWithMethodsOf is described with its methods (#356)", async () => {
		const first = serviceWithMethodsOf(make, { index: 1, remove: [1, 2] });
		const second = serviceWithMethodsOf(make, { index: 1 });
		const wrapped = serviceWithMethodsOf(memoryMail(), { send: 1 });
		expectTypeOf(first).toEqualTypeOf<
			ServiceFactory<ReturnType<typeof make>>
		>();
		expect(first).not.toBe(make);
		expect(((await first(scope)) as ReturnType<typeof make>).index("a")).toBe(
			"a",
		);
		const { services } = applicationOf({
			name: "declaring",
			services: { first, second, wrapped, plain: make },
		}).describe();
		expect(services).toEqual({
			first: { from: "declaring", methods: { index: 1, remove: [1, 2] } },
			second: { from: "declaring", methods: { index: 1 } },
			wrapped: { from: "declaring", methods: { send: 1 } },
			plain: { from: "declaring" },
		});
	});

	test("a factory or methods that are wrong are refused (#356)", () => {
		for (const [factory, methods] of [
			[1, {}],
			[make, null],
			[make, []],
			[make, { index: -1 }],
			[make, { index: [2, 1] }],
			[make, { $index: 1 }],
			[make, { constructor: 1 }],
		] as const) {
			expect(() =>
				serviceWithMethodsOf(factory as never, methods as never),
			).toThrow(InvalidUseCaseDeclaration);
		}
	});

	test("a method the value lacks does not type (#356)", () => {
		// @ts-expect-error: the value has no "nope"
		serviceWithMethodsOf(make, { index: 1, nope: 1 });
		// @ts-expect-error: nor does the value of an async factory
		serviceWithMethodsOf(async () => make(), { nope: 1 });

		const maybe = () => (Math.random() > 0.5 ? make() : undefined);
		serviceWithMethodsOf(maybe, { index: 1 });
		// @ts-expect-error: a value that may be missing still has no "nope"
		serviceWithMethodsOf(maybe, { nope: 1 });
		const later = async () => (Math.random() > 0.5 ? make() : null);
		// @ts-expect-error: nor an async one that may be null
		serviceWithMethodsOf(later, { nope: 1 });

		const versioned = () => ({ version: 2, close: () => {} });
		serviceWithMethodsOf(versioned, { close: 0 });
		// @ts-expect-error: a property that is not a function is no method
		serviceWithMethodsOf(versioned, { version: 1 });
		// @ts-expect-error: nor on a value that has no method at all
		serviceWithMethodsOf(() => ({ version: 2 }), { version: 1 });

		type Either = { open(): void } | { shut(): void };
		const either = (): Either => ({ open: () => {} });
		serviceWithMethodsOf(either, {});
		// @ts-expect-error: a union without a common method has none to list
		serviceWithMethodsOf(either, { open: 0 });

		// a method that may be missing can be listed
		serviceWithMethodsOf((): { flush?(): void } => ({}), { flush: 0 });

		// what is not typed accepts any name
		serviceWithMethodsOf((() => make()) as ServiceFactory, { anything: 1 });
		serviceWithMethodsOf(() => JSON.parse("{}"), { anything: 1 });
	});
});

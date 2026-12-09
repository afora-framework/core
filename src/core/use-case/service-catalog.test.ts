import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	type ApplicationDescription,
	type ServiceDescription,
	serviceFactoryOf,
} from "../../adapters";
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
});

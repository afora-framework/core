import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
} from "../../index";

const ctx = StdUseCases.context;
const token = { secret: { env: "DERIVE_GUARDS_SECRET" } } as const;
const login = { email: "ana@example.com", password: "Long-enough-password-1" };

// biome-ignore lint/suspicious/noExplicitAny: each test gives its own `derive`
type Derive = any;

/** The repository of a new class, since the guards remember by class. */
function accounts(derive: Derive) {
	class Account extends entityOf(
		blueprintOf((ctx) => ({
			company: ctx.string,
			team: ctx.optional.string,
			tenant: ctx.optional.string,
			seat: ctx.integer,
			generation: ctx.integer,
		})),
		{
			name: "Account",
			sensitive: ["generation"],
			change: ["generation"],
			plugins: (ctx) => [ctx.authenticatable],
			derive,
		},
	) {}
	return repositoryOf({
		entity: Account,
		provider: inMemoryProvider(),
		actions: ["findById", "findByEmail", "create", "increment"],
	});
}
const claims = { tenant: "tenant" } as const;

describe("SEC-82: a derived key counts as taken from the input it comes from", () => {
	const chains: [string, Derive][] = [
		["a copy", { tenant: "company" }],
		["a chain of copies", { team: "company", tenant: "team" }],
		["a function", { tenant: () => "x" }],
		["a copy of what a function gives", { team: () => "x", tenant: "team" }],
	];
	test.each(chains)(
		"SEC-82: register refuses a key of the token through %s",
		(_, derive) => {
			const register = (Accounts: ReturnType<typeof accounts>) =>
				ctx.register(Accounts, { omit: ["team", "tenant"] });
			const issue = (Accounts: ReturnType<typeof accounts>) =>
				ctx.login(Accounts, { token: { ...token, claims } });
			const first = accounts(derive);
			issue(first);
			expect(() => register(first)).toThrow('The entity derives "tenant"');
			const second = accounts(derive);
			register(second);
			expect(() => issue(second)).toThrow('The entity derives "tenant"');
		},
	);

	test("SEC-82: takesTokenKeys lifts it for a claim, never for the token version", () => {
		const admin = {
			omit: ["team", "tenant", "generation"],
			takesTokenKeys: true,
			access: { scopes: ["admin"] },
		} as const;
		const claimed = accounts({ tenant: "company", generation: () => 1 });
		ctx.login(claimed, { token: { ...token, claims } });
		expect(() => ctx.register(claimed, admin as never)).not.toThrow();
		const versioned = accounts({ generation: "seat" });
		ctx.login(versioned, {
			token: {
				...token,
				refresh: { expiresIn: 60 },
				versionFrom: "generation",
			},
		});
		expect(() => ctx.register(versioned, admin as never)).toThrow(
			'The entity derives "generation"',
		);
	});

	test("SEC-82: a key the use case sets ends the chain", () => {
		const Accounts = accounts({ team: "company", tenant: "team" });
		ctx.login(Accounts, { token: { ...token, claims } });
		expect(() =>
			ctx.register(Accounts, { values: { team: "none" }, omit: ["tenant"] }),
		).not.toThrow();
	});

	test("SEC-82: create and register refuse the key of the proven email", () => {
		class Link extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Link", versioned: true, plugins: (ctx) => [ctx.emailLink] },
		) {}
		const Links = repositoryOf({
			entity: Link,
			actions: ["findByEmail", "findByDigest", "create", "update", "findMany"],
		});
		const members = (derive: Derive) => {
			class Member extends entityOf(
				blueprintOf((ctx) => ({
					name: ctx.text,
					contact: ctx.email,
					verifiedEmail: ctx.optional.email,
				})),
				{
					name: "Member",
					sensitive: ["verifiedEmail"],
					change: ["verifiedEmail"],
					plugins: (ctx) => [ctx.authenticatable],
					derive,
				},
			) {}
			return repositoryOf({
				entity: Member,
				actions: ["findById", "findByEmail", "create", "update"],
			});
		};
		for (const derive of [
			{ verifiedEmail: "contact" },
			// It reads the email, a key of a plugin.
			{ verifiedEmail: (value: { email: string }) => value.email },
		]) {
			for (const make of ["create", "register"] as const) {
				const Members = members(derive);
				ctx.emailLinkFinish(Members, {
					links: Links,
					token,
					verified: "verifiedEmail",
				});
				expect(() =>
					(ctx[make] as (...args: unknown[]) => unknown)(Members, {
						omit: ["verifiedEmail"],
					}),
				).toThrow('The entity derives "verifiedEmail"');
			}
		}
	});

	test("SEC-82: a computed key that before leaves absent stays absent", async () => {
		const Accounts = accounts({ tenant: "company", team: "tenant" });
		const run = (tenant: string | undefined, email: string) =>
			commandOf({
				name: "Accounts",
				useCases: (ctx) => ({
					create: ctx.create(Accounts, {
						computed: ["tenant"],
						omit: ["team"],
						before: ({ input }) => ({ ...input, tenant }),
					}),
				}),
			}).run("create", {
				...login,
				email,
				company: "acme",
				seat: 1,
				generation: 1,
			});
		const { item } = await run(undefined, "a@example.com");
		expect([item.company, item.tenant, item.team]).toEqual([
			"acme",
			undefined,
			undefined,
		]);
		const { item: given } = await run("umbrella", "b@example.com");
		expect([given.tenant, given.team]).toEqual(["umbrella", "umbrella"]);
	});
});

import { describe, expect, test } from "bun:test";
import {
	type AnyUseCaseClass,
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	UseCaseUnavailable,
} from "../../index";

// #216: the record of the keys a token is made from is per process, not per
// application: two applications can share one database, so a register that
// takes `roles` in one must still be refused next to a login that reads them
// in the other.

process.env.AFORA_TOKEN_KEYS_PROCESS_SECRET =
	"a-secret-of-at-least-thirty-two-characters";

const token = {
	secret: { env: "AFORA_TOKEN_KEYS_PROCESS_SECRET" },
	scopesFrom: "roles",
} as const;
const admin = { scopes: ["users:admin"] };

function shared() {
	class Member extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string, roles: ctx.list.string })),
		{ plugins: (ctx) => [ctx.authenticatable] },
	) {}
	const Members = repositoryOf({
		entity: Member,
		provider: inMemoryProvider(),
		actions: ["findById", "findByEmail", "create"],
	});
	return { Member, Members };
}

describe("takesTokenKeys is recorded per process (#216)", () => {
	test("a public register of one application is refused next to the login of another (#216)", () => {
		for (const registerFirst of [true, false]) {
			const { Member, Members } = shared();
			const applicationWith = (kind: "register" | "login") =>
				applicationOf({
					name: kind,
					entities: { Member },
					repositories: { Members },
					commands: {
						Auth: commandOf({
							name: "Auth",
							useCases: (ctx): Record<string, AnyUseCaseClass> =>
								kind === "register"
									? { register: ctx.register(Members) }
									: { login: ctx.login(Members, { token }) },
						}),
					},
				});
			const declare = () => {
				if (registerFirst) {
					applicationWith("register");
					applicationWith("login");
				} else {
					applicationWith("login");
					applicationWith("register");
				}
			};
			expect(declare).toThrow(UseCaseUnavailable);
		}
	});

	test("an administrator's register with takesTokenKeys of one application lets the login of another stand, and a public register is still refused (#216)", () => {
		const { Members } = shared();
		commandOf({
			name: "Admin",
			useCases: (ctx) => ({
				register: ctx.register(Members, {
					takesTokenKeys: true,
					access: admin,
				}),
			}),
		});
		commandOf({
			name: "Login",
			useCases: (ctx) => ({ login: ctx.login(Members, { token }) }),
		});
		// The record of the second still binds a third, in whatever command.
		expect(() =>
			commandOf({
				name: "Public",
				useCases: (ctx) => ({ register: ctx.register(Members) }),
			}),
		).toThrow(UseCaseUnavailable);
	});

	test("docs/auth.md says why the record is per process (#216)", async () => {
		const text = await Bun.file(
			new URL("../../../docs/auth.md", import.meta.url),
		).text();
		const line = text
			.split("\n")
			.find((entry) => entry.includes("`takesTokenKeys: true`"));
		expect(line).toBeDefined();
		expect(line).toMatch(/per process|whole process|same process/i);
		expect(line).toMatch(/database|storage|store/i);
	});
});

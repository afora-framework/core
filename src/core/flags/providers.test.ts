import { describe, expect, it, test } from "bun:test";
import { blueprintOf } from "../../std/blueprint";
import { entityOf } from "../../std/entity";
import { BooleanProperty } from "../../std/properties/primitives";
import { manualClock } from "../../testing/clock";
import { flagProviderContract } from "../../testing/flag-provider-contract";
import { repositoryOf } from "../repository/repository";
import { withRuntime } from "../runtime-scope";
import { InvalidFlagDeclaration, InvalidFlagRules } from "./exceptions";
import { flagOf } from "./flag";
import { inMemoryFlags, repositoryFlags } from "./providers";

class FlagRules extends entityOf(
	blueprintOf((ctx) => ({ key: ctx.string.with({}), rules: ctx.json })),
	{ name: "FlagRules", unique: ["key"], change: ["rules"] },
) {}

const rulesRepository = () =>
	repositoryOf({
		entity: FlagRules,
		actions: ["findMany", "create", "update"],
	});

flagProviderContract({ describe, it, expect }, () => inMemoryFlags());
flagProviderContract({ describe, it, expect }, () =>
	repositoryFlags(rulesRepository()),
);

const beta = flagOf({ name: "beta", field: BooleanProperty, default: false });

describe("inMemoryFlags", () => {
	test("refuses a bad rule when it is saved (#373)", async () => {
		const flags = inMemoryFlags();
		await flags.save(beta, { rules: [{ value: true }] });
		const refused = flags.save(beta, { rules: [{ value: "yes" }] });
		await expect(refused).rejects.toThrow(InvalidFlagRules);
		await expect(flags.save(beta, undefined)).rejects.toThrow(InvalidFlagRules);
		expect(await flags.rulesOf("beta", {})).toEqual({
			rules: [{ value: true }],
		});
	});

	test("keeps a copy of what was saved (#373)", async () => {
		const flags = inMemoryFlags();
		const rules = { rules: [{ value: true }] };
		await flags.save(beta, rules);
		rules.rules.length = 0;
		expect((await flags.rulesOf("beta", {}))?.rules).toHaveLength(1);
	});
});

describe("repositoryFlags", () => {
	test("reads again after cacheFor, and not before (#373)", async () => {
		const repository = rulesRepository();
		const clock = manualClock();
		await withRuntime({ clock }, async () => {
			const reader = repositoryFlags(repository, {
				cacheFor: { seconds: 10 },
			});
			const writer = repositoryFlags(repository);
			expect(await reader.rulesOf("beta", {})).toBe(undefined);
			await writer.save(beta, { rules: [{ value: true }] });
			clock.advance({ seconds: 9 });
			expect(await reader.rulesOf("beta", {})).toBe(undefined);
			clock.advance({ seconds: 2 });
			expect((await reader.rulesOf("beta", {}))?.rules).toHaveLength(1);
		});
	});

	test("refuses a bad rule, and a repository that cannot keep them (#373)", async () => {
		const flags = repositoryFlags(rulesRepository());
		await expect(flags.save(beta, { rules: [{}] })).rejects.toThrow(
			InvalidFlagRules,
		);
		expect(await flags.rulesOf("beta", {})).toBe(undefined);
		expect(() =>
			repositoryFlags(
				repositoryOf({ entity: FlagRules, actions: ["findMany"] }) as never,
			),
		).toThrow(InvalidFlagDeclaration);
	});
});

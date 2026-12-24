import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	providerFrom,
	providersOf,
	repositoryOf,
	resetApplication,
} from "../../index";
import type { IRepositoryProvider } from "../repository/types/repository.interface";

afterEach(() => resetApplication());

class Note extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, text: ctx.string })),
	{ name: "Note" },
) {}
const scope = { key: "projectId", context: "projectId" } as const;

/** A provider that does not say it keeps tenants apart. */
const plain = (): IRepositoryProvider => {
	const provider = inMemoryProvider();
	return Object.create(provider, {
		capabilities: { value: { ...provider.capabilities, scopes: false } },
	});
};

const startOf = async (app: { start(): Promise<unknown> }) => {
	try {
		await app.start();
	} catch (error) {
		return error as { name: string; message: string };
	}
	return undefined;
};

describe("a scoped repository and a provider made on start", () => {
	const Notes = repositoryOf({ entity: Note, actions: ["findMany"], scope });
	const appOf = (make: () => IRepositoryProvider) =>
		applicationOf({
			name: "notes",
			entities: { Note },
			repositories: { Notes },
			provider: providerFrom(make),
		});

	test("the start refuses one that does not keep tenants apart (#352)", async () => {
		const app = appOf(plain);
		const error = await startOf(app);
		expect(error?.name).toBe("InvalidRepositoryDeclaration");
		expect(error?.message).toContain('"Notes"');
		expect(error?.message).toContain("capabilities.scopes");
		expect(app.started).toBe(false);
	});

	test("the start takes one that does (#352)", async () => {
		const app = appOf(inMemoryProvider);
		expect(await startOf(app)).toBeUndefined();
		expect(app.started).toBe(true);
	});

	test("a provider of providersOf is checked too (#352)", async () => {
		const Providers = providersOf({ main: providerFrom(plain) });
		const Own = repositoryOf({
			entity: Note,
			actions: ["findMany"],
			provider: Providers.main,
			scope,
		});
		const app = applicationOf({
			name: "notes",
			entities: { Note },
			repositories: { Own },
			providers: Providers,
		});
		expect((await startOf(app))?.name).toBe("InvalidRepositoryDeclaration");
	});

	test("describe gives the scope of a repository that declares one (#352)", () => {
		const Every = repositoryOf({ entity: Note, actions: ["findMany"] });
		const app = applicationOf({
			name: "notes",
			entities: { Note },
			repositories: { Notes, Every },
		});
		const { repositories } = app.describe();
		expect(repositories.Notes?.scope).toEqual(scope);
		expect(repositories.Every).not.toHaveProperty("scope");
	});
});

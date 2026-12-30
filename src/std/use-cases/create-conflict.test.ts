import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	RepositoryUniqueViolation,
	repositoryOf,
} from "../../index";

class Tag extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{ unique: ["name"] },
) {}

const Taken = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TagTaken",
	message: "The tag exists.",
});

const refusalOf = async (errors?: { conflict: typeof Taken }) => {
	const Tags = repositoryOf({
		entity: Tag,
		provider: inMemoryProvider(),
		actions: ["create"],
	});
	const Desk = commandOf({
		name: "Desk",
		useCases: (ctx) => ({ create: ctx.create(Tags, { errors }) }),
	});
	await Desk.run("create", { name: "a" });
	return Desk.run("create", { name: "a" }).then(
		() => undefined,
		(error: Error) => error,
	);
};

describe("errors.conflict of the standard create", () => {
	test("is thrown for a repeated unique key", async () => {
		expect(await refusalOf({ conflict: Taken })).toBeInstanceOf(Taken);
	});

	test("not given, the violation of the repository stays", async () => {
		expect(await refusalOf()).toBeInstanceOf(RepositoryUniqueViolation);
	});
});

describe("errors.conflict of import", () => {
	test.each(["all", "valid"] as const)(
		"a repeated key keeps its column in the report of a mode %s",
		async (mode) => {
			const Tags = repositoryOf({
				entity: Tag,
				provider: inMemoryProvider(),
				actions: ["create"],
			});
			const Desk = commandOf({
				name: "Desk",
				useCases: (ctx) => ({
					import: ctx.import(Tags, {
						columns: ["name"],
						mode,
						errors: { conflict: Taken },
					}),
				}),
			});
			const report = await Desk.run("import", {
				content: "name\r\na\r\na\r\n",
			});
			expect(report.issues).toEqual([
				expect.objectContaining({
					row: 3,
					column: "name",
					code: "RepositoryUniqueViolation",
				}),
			]);
		},
	);
});

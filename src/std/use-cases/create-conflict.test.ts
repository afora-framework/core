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

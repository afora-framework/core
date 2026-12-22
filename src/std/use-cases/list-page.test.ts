import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "../../index";

class Lesson extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {}

function lessons() {
	const Lessons = repositoryOf({
		entity: Lesson,
		provider: inMemoryProvider(),
		actions: ["findPage"],
	});
	const Course = commandOf({
		name: "Course",
		useCases: (ctx) => ({ lessons: ctx.list(Lessons) }),
	});
	return Course;
}

describe("the page of list", () => {
	test("refuses a limit under 1 and an offset under 0 as invalid input (#468)", async () => {
		for (const page of [{ limit: 0 }, { limit: -1 }, { offset: -1 }]) {
			const failure = await lessons()
				.run("lessons", page)
				.catch((error: unknown) => error);
			expect(failure).toMatchObject({ name: "InvalidUseCaseInput" });
		}
	});

	test("takes the first values that are valid", async () => {
		expect(
			await lessons().run("lessons", { limit: 1, offset: 0 }),
		).toMatchObject({
			items: [],
			total: 0,
			limit: 1,
			offset: 0,
		});
	});
});

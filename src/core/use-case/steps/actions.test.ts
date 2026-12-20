import { describe, expect, test } from "bun:test";
import { blueprintOf, recordOf } from "../../..";
import { RUNNERS } from "./steps.fixtures";

describe.each(RUNNERS)("a step, on %s", (_, { useCaseOf }) => {
	test("a record with a method named then is bound as it is, not awaited (#362)", async () => {
		class Promiselike extends recordOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
		) {
			// biome-ignore lint/suspicious/noThenProperty: what the test is about
			then(resolve: (value: string) => void) {
				resolve("not the record");
			}
		}
		class Bind extends useCaseOf({
			name: "Bind",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ name: ctx.string })),
			steps: [
				{ build: Promiselike, values: { name: "ana" }, as: "record" },
				{ return: { name: "$record.name" } },
			],
		}) {}
		expect(await Bind.run({})).toEqual({ name: "ana" });
	});
});

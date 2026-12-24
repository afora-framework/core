import { describe, expect, test } from "bun:test";
import { applicationOf, blueprintOf, commandOf, useCaseOf } from "../..";
import { CurrentDeliveryKey } from "../use-case/scope";
import { CurrentDelivery } from "./current";

const Nothing = blueprintOf(() => ({}));
const Seen = blueprintOf((ctx) => ({
	id: ctx.optionalOf(ctx.string),
	attempt: ctx.optionalOf(ctx.integer),
}));

class Child extends useCaseOf({
	name: "Child",
	blueprint: Nothing,
	response: Seen,
	dependencies: { delivery: CurrentDelivery },
}) {
	async execute({ delivery } = this.dependencies) {
		return { id: delivery?.id, attempt: delivery?.attempt };
	}
}

class Parent extends useCaseOf({
	name: "Parent",
	blueprint: Nothing,
	response: Seen,
	dependencies: { child: Child },
}) {
	async execute({ child } = this.dependencies) {
		return child({});
	}
}

const Work = commandOf({ name: "Work", useCases: { run: Parent } });
const delivered = { [CurrentDeliveryKey]: { id: "d1", attempt: 2 } } as object;

describe("CurrentDelivery", () => {
	test("is undefined outside a delivery (#486)", async () => {
		expect(await Work.run("run", {})).toEqual({});
		expect(await Child.run({})).toEqual({});
	});

	test("gives the id and the attempt to every use case of the call (#486)", async () => {
		expect(await Work.run("run", {}, delivered as never)).toEqual({
			id: "d1",
			attempt: 2,
		});
	});

	test("reaches the use cases an application binds, and describe names it (#486)", async () => {
		const app = applicationOf({
			name: "app",
			useCases: { Child, Parent },
			commands: { Work },
		});
		expect(await app.commands.Work.run("run", {}, delivered as never)).toEqual({
			id: "d1",
			attempt: 2,
		});
		expect(app.describe().useCases.Child?.dependencies).toEqual({
			delivery: { kind: "delivery", ref: "CurrentDelivery" },
		});
	});

	test("takes an override only when it is a delivery (#486)", async () => {
		expect(
			await new Child({}).execute({ delivery: { id: "x", attempt: 1 } }),
		).toEqual({ id: "x", attempt: 1 });
		expect(await new Child({}).execute({ delivery: undefined })).toEqual({
			id: undefined,
			attempt: undefined,
		});
		expect(
			await Child.run({}, { replace: [[CurrentDelivery, undefined]] }),
		).toEqual({});
		await expect(
			new Child({}).execute({ delivery: { id: "", attempt: 0 } }),
		).rejects.toThrow();
	});
});

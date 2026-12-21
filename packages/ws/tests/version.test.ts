import { expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import { websocket } from "../src/index";

class Page extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, secret: ctx.string })),
	{ change: ["title"], sensitive: ["secret"], versioned: true },
) {}

test("a message with another version gets the entity as stored now, masked (#371)", async () => {
	const Pages = repositoryOf({
		entity: Page,
		actions: ["create", "findById", "update"],
	});
	const Site = commandOf({
		name: "Site",
		useCases: { update: StdUseCases.context.update(Pages) },
	});
	const endpoint = outputOf({
		name: "Live",
		commands: [Site],
		pipe: [websocket()],
	}).build();
	const { id } = await Pages.create(
		new Page({ title: "Home", secret: "s3cret" }),
	);
	const send = (input: object) =>
		endpoint.handle({ id: 1, op: "Site.update", input: { id, ...input } });

	expect(await send({ title: "B", version: 1 })).toMatchObject({
		value: { item: { title: "B", version: 2 } },
	});
	const stale = await send({ title: "C", version: 1 });
	expect(stale).toMatchObject({
		problem: {
			title: "RepositoryConcurrencyConflict",
			status: 409,
			current: { title: "B", version: 2 },
		},
	});
	expect(JSON.stringify(stale)).not.toContain("s3cret");
});

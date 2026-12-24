import { expect, test } from "bun:test";
import type { Spec } from "@afora/codegen";
import {
	applicationOf,
	blueprintOf,
	type EventDefinition,
	entityOf,
	eventOf,
} from "@afora/core";
import {
	projectDifferences,
	projectViewOfDescription,
	projectViewOfSpec,
} from "../src/project-view";

const Named = blueprintOf((ctx) => ({ title: ctx.text }));

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{
		name: "Post",
		onCreate: () => Created,
		emits: () => [Moved, Plain],
	},
) {}
const Created: EventDefinition = eventOf("created", Post, { payload: Named });
const Moved: EventDefinition = eventOf("moved", Post, {
	payload: blueprintOf((ctx) => ({ id: ctx.id, name: ctx.text })),
	from: { name: "title" },
});
const Plain: EventDefinition = eventOf("plain", Post);

const spec = (moved: object): Spec =>
	({
		version: 1,
		name: "app",
		blueprints: { Named: { fields: { title: "text" } } },
		entities: {
			Post: {
				fields: { title: "text" },
				events: {
					onCreate: { name: "created", payload: "Named" },
					emits: [
						{
							name: "moved",
							payload: { fields: moved },
							from: { name: "title" },
						},
						"plain",
					],
				},
			},
		},
	}) as Spec;

test("afora_project gives the payloads of the events, from a spec and a description (#417)", () => {
	const inApp = projectViewOfDescription(
		applicationOf({
			name: "app",
			blueprints: { Named },
			entities: { Post },
		}).describe(),
	);
	const inFile = projectViewOfSpec(spec({ id: "id", name: "text" }));
	for (const view of [inApp, inFile]) {
		expect(view.entities[0]?.payloads).toEqual({
			created: "Named",
			moved: ["id", "name"],
		});
	}
	expect(projectDifferences(inApp, inFile).join()).not.toContain("payloads");
	expect(
		projectDifferences(inApp, projectViewOfSpec(spec({ name: "text" }))).join(),
	).toContain('The events of the entity "Post" have the payloads');
});

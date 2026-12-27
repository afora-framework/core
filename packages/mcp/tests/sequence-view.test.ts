import { expect, test } from "bun:test";
import type { Spec } from "@afora/codegen";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import {
	projectViewOfDescription,
	projectViewOfSpec,
} from "../src/project-view";

test("afora_project gives the sequences of an entity, from a spec and a description (#353)", () => {
	const spec = {
		version: 1,
		name: "app",
		entities: {
			Deploy: {
				fields: {
					projectId: "string",
					number: { sequence: { per: "projectId" } },
					position: { sequence: {} },
				},
			},
			Note: { fields: { text: "text" } },
		},
	} as unknown as Spec;
	class Deploy extends entityOf(
		blueprintOf((ctx) => ({
			projectId: ctx.string,
			number: ctx.sequence({ per: "projectId" }),
			position: ctx.sequence(),
		})),
		{ name: "Deploy" },
	) {}
	class Note extends entityOf(
		blueprintOf((ctx) => ({ text: ctx.text })),
		{ name: "Note" },
	) {}
	const App = applicationOf({
		name: "app",
		entities: { Deploy, Note },
		repositories: {
			Deploys: repositoryOf({
				entity: Deploy,
				actions: ["create"],
				provider: inMemoryProvider(),
			}),
		},
		commands: {},
	});
	for (const view of [
		projectViewOfSpec(spec),
		projectViewOfDescription(App.describe()),
	]) {
		const [deploy, note] = view.entities;
		expect(deploy?.sequences).toEqual({ number: "projectId", position: null });
		expect(note).not.toHaveProperty("sequences");
	}
});

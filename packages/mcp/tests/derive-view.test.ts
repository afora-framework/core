import { expect, test } from "bun:test";
import type { Spec } from "@afora/codegen";
import { applicationOf, blueprintOf, entityOf } from "@afora/core";
import {
	projectDifferences,
	projectViewOfDescription,
	projectViewOfSpec,
} from "../src/project-view";

const spec = {
	version: 1,
	name: "app",
	entities: {
		Post: {
			fields: { title: "text", slug: "slug", label: "text" },
			derive: { slug: "title" },
		},
		Note: { fields: { text: "text" } },
	},
} as unknown as Spec;

class Note extends entityOf(
	blueprintOf((ctx) => ({ text: ctx.text })),
	{ name: "Note" },
) {}

const post = (derive: object) =>
	class Post extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text,
			slug: ctx.slug,
			label: ctx.text,
		})),
		{ name: "Post", derive },
	) {};

const viewOf = (Post: ReturnType<typeof post>) =>
	projectViewOfDescription(
		applicationOf({ name: "app", entities: { Post, Note } }).describe(),
	);

test("afora_project gives what an entity derives, from a spec and a description (#416)", () => {
	const inFile = projectViewOfSpec(spec);
	const same = viewOf(post({ slug: "title" }));
	for (const view of [inFile, same]) {
		const [entity, note] = view.entities;
		expect(entity?.derive).toEqual({ slug: "title" });
		expect(note).not.toHaveProperty("derive");
	}
	const other = viewOf(post({ slug: "title", label: () => "x" }));
	expect(other.entities[0]?.derive).toEqual({ slug: "title", label: null });
	expect(projectDifferences(same, inFile).join()).not.toContain("derives");
	expect(projectDifferences(other, inFile).join()).toContain(
		'The entity "Post" derives',
	);
});

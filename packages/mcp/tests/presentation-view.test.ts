import { expect, test } from "bun:test";
import type { Spec } from "@afora/codegen";
import { applicationOf, blueprintOf, entityOf } from "@afora/core";
import {
	projectViewOfDescription,
	projectViewOfSpec,
} from "../src/project-view";

const presentation = { label: "patient", columns: ["name"] };

test("afora_project tells how an entity is shown, from a spec and a description (#368)", () => {
	class Patient extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.text })),
		{ name: "Patient", presentation },
	) {}
	class Room extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.text })),
		{ name: "Room" },
	) {}
	const App = applicationOf({ name: "clinic", entities: { Patient, Room } });
	const spec = {
		version: 1,
		name: "clinic",
		entities: {
			Patient: { fields: { name: "text" }, presentation },
			Room: { fields: { name: "text" } },
		},
	} as unknown as Spec;
	for (const view of [
		projectViewOfSpec(spec),
		projectViewOfDescription(App.describe()),
	]) {
		const [patient, room] = view.entities;
		expect(patient?.presentation).toEqual(presentation);
		expect(room).not.toHaveProperty("presentation");
	}
});

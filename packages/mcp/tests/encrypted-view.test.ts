import { expect, test } from "bun:test";
import type { Spec } from "@afora/codegen";
import { applicationOf, blueprintOf, entityOf } from "@afora/core";
import {
	projectViewOfDescription,
	projectViewOfSpec,
} from "../src/project-view";
import { keysWith } from "../src/receipt";

const spec = {
	version: 1,
	name: "clinic",
	entities: {
		Patient: {
			fields: { name: "text", document: "text", weight: "number" },
			encrypted: ["document", "weight"],
			acceptPlain: ["weight"],
		},
		Room: { fields: { name: "text" } },
	},
} as unknown as Spec;

test("afora_project tells what an entity stores encrypted, from a spec and a description (#197)", () => {
	class Patient extends entityOf(
		blueprintOf((ctx) => ({
			name: ctx.text,
			document: ctx.text,
			weight: ctx.number,
		})),
		{
			name: "Patient",
			encrypted: ["document", "weight"],
			acceptPlain: ["weight"],
		},
	) {}
	class Room extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.text })),
		{ name: "Room" },
	) {}
	const App = applicationOf({ name: "clinic", entities: { Patient, Room } });
	for (const view of [
		projectViewOfSpec(spec),
		projectViewOfDescription(App.describe()),
	]) {
		const [patient, room] = view.entities;
		expect(patient?.encrypted).toEqual(["document", "weight"]);
		expect(patient?.acceptPlain).toEqual(["weight"]);
		expect(room).not.toHaveProperty("encrypted");
		expect(room).not.toHaveProperty("acceptPlain");
	}
});

test("an encrypted key is told as masked (#197)", () => {
	const { Patient } = spec.entities as unknown as Record<string, object>;
	expect(keysWith(Patient as never, "sensitive", {})).toEqual([
		"document",
		"weight",
	]);
});

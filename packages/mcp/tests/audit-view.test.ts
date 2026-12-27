import { expect, test } from "bun:test";
import type { Spec } from "@afora/codegen";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import { AuditEntry, auditEntriesOf } from "@afora/core/experimental";
import { guaranteesOf } from "../src/guarantees";
import {
	projectDifferences,
	projectViewOfDescription,
	projectViewOfSpec,
} from "../src/project-view";

const spec = {
	version: 1,
	name: "clinic",
	provider: "inMemory",
	audit: {},
	entities: { Patient: { fields: { name: "text" } } },
	repositories: {
		Patients: { entity: "Patient", actions: ["create"], audit: true },
	},
} as unknown as Spec;

const patients = (audit: boolean) => {
	class Patient extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.text })),
		{ name: "Patient" },
	) {}
	const Patients = repositoryOf({
		entity: Patient,
		actions: ["create"],
		audit,
	});
	const AuditEntries = auditEntriesOf();
	return projectViewOfDescription(
		applicationOf({
			name: "clinic",
			provider: inMemoryProvider(),
			entities: { Patient, AuditEntry },
			repositories: { Patients, AuditEntries },
			audit: { repository: AuditEntries },
		}).describe(),
	);
};

test("afora_project tells which repositories are audited, and when the two differ (#367)", () => {
	const file = projectViewOfSpec(spec);
	const app = patients(true);
	for (const { repositories } of [file, app]) {
		expect(repositories.find(({ name }) => name === "Patients")?.audit).toBe(
			true,
		);
	}
	const generated = ["AuditEntries", "AuditEntry"];
	expect(projectDifferences(app, file, false, generated)).toEqual([]);
	expect(projectDifferences(patients(false), file, false, generated)).toEqual([
		'The repository "Patients" is audited only in afora.json.',
	]);
});

test("a repository that stops being audited is a guarantee lost (#367)", () => {
	const quiet = {
		...spec,
		repositories: { Patients: { entity: "Patient", actions: ["create"] } },
	} as unknown as Spec;
	expect(
		JSON.stringify(
			guaranteesOf(
				{ spec, extended: {} } as never,
				{ spec: quiet, extended: {} } as never,
			).lost,
		),
	).toContain("audit: Patients");
});

import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import { aesGcmCipher } from "@afora/core/experimental";
import { dynamoDbProvider } from "../src/index";
import { miniDynamo } from "./support";

// biome-ignore lint/suspicious/noExplicitAny: applications declared by options
type Any = any;
const cipher = aesGcmCipher({
	keys: { a: btoa("k".repeat(32)) },
	current: "a",
});

for (const way of ["migrate", "patch", "delete", "scope"] as const) {
	test(`a key that was unique and searched leaves no text of it once encrypted: ${way} (SEC-130)`, async () => {
		const mini = miniDynamo();
		const build = (encrypted: boolean): Any => {
			class Patient extends entityOf(
				blueprintOf((ctx) => ({ clinic: ctx.string, notes: ctx.string })),
				{
					name: "Patient",
					change: ["notes"],
					...(encrypted
						? { encrypted: ["notes"], acceptPlain: ["notes"] }
						: { unique: ["notes"] }),
				} as Any,
			) {}
			const Patients = (repositoryOf as Any)({
				entity: Patient,
				actions: ["create", "findById", "patch", "delete"],
				...(way === "scope"
					? { scope: { key: "clinic", context: "clinic" } }
					: {}),
				...(encrypted
					? {}
					: {
							text: ["notes"],
							indexes: {
								byNotes: { where: ["clinic"], startsWith: "notes" },
							},
						}),
			});
			return applicationOf({
				name: "clinic",
				runtime: { cipher },
				provider: dynamoDbProvider({
					table: "t",
					client: mini.client,
				} as Any),
				entities: { Patient },
				repositories: { Patients },
				useCases: {
					Make: StdUseCases.context.create(Patients, { name: "Make" }),
				},
			});
		};
		const stored = () => JSON.stringify(mini.items("t")).toLowerCase();
		const { item } = await build(false).useCases.Make.run(
			way === "scope" ? { notes: "Canary" } : { clinic: "c", notes: "Canary" },
			way === "scope" ? { context: { clinic: "c" } } : {},
		);
		const { id } = item;
		expect(stored()).toContain("canary");
		const app = build(true);
		const { Patients } = app.repositories;
		if (way === "delete") {
			await Patients.delete(id);
			expect(stored()).not.toContain("canary");
			return;
		}
		const reportOf = async (mode: "check" | "apply") =>
			(await app.migrate({ mode })).entities.Patient;
		// It encrypts the value, and leaves the keys of the item as they were.
		if (way === "patch") await Patients.patch(id, { notes: "Canary" });
		expect(await reportOf("check")).toMatchObject({ upToDate: 0, upgraded: 1 });
		expect(await reportOf("apply")).toMatchObject({ upgraded: 1, invalid: [] });
		expect(stored()).not.toContain("canary");
		expect(await reportOf("check")).toMatchObject({ upToDate: 1, upgraded: 0 });
		if (way === "scope") return;
		expect((await Patients.findById(id))?.notes).toBe("Canary");
	});
}

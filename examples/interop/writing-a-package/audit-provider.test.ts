import { describe, expect, it, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { providerContract } from "@afora/core/testing";
import { auditProvider, type Write } from "./audit-provider.ts";

class Note extends entityOf(
	blueprintOf((ctx) => ({ text: ctx.text })),
	{ change: ["text"] },
) {}

describe("auditProvider, the worked package of docs/writing-a-package.md", () => {
	// The contract of a repository provider: what every package of this kind runs
	providerContract({ describe, it, expect }, () => auditProvider());

	test("onWrite hears each write, and a read is not one", async () => {
		const writes: Write[] = [];
		const Notes = repositoryOf({
			entity: Note,
			actions: ["findById", "create", "update", "delete"],
			provider: auditProvider({}, { onWrite: (write) => writes.push(write) }),
		});

		const note = await Notes.create({ text: "first" });
		await Notes.findById(note.id);
		await Notes.update(note.change.text("second"));
		await Notes.delete(note);

		expect(writes.map((write) => write.op)).toEqual([
			"insert",
			"update",
			"remove",
		]);
	});

	test("increment and the writes of a transaction are heard too", async () => {
		const writes: Write[] = [];
		const provider = auditProvider({}, { onWrite: (w) => writes.push(w) });
		const context = {
			entity: Note,
			name: "NoteRepository",
			unique: ["id"],
		} as unknown as RepositoryContext;

		await provider.insert(context, { id: "a", hits: 0 });
		await provider.increment?.(context, "a", { hits: 1 });
		await provider.transaction?.(async (scoped) => {
			await scoped.insert(context, { id: "b", hits: 0 });
			await scoped.remove(context, "b");
		});

		expect(writes.map((write) => write.op)).toEqual([
			"insert",
			"increment",
			"insert",
			"remove",
		]);
		expect(writes.every((write) => write.repository === "NoteRepository")).toBe(
			true,
		);
	});

	test("describe() names the provider, with its options", () => {
		const Notes = repositoryOf({
			entity: Note,
			actions: ["findById"],
			provider: auditProvider({ label: "notes" }),
		});
		const description = applicationOf({
			name: "notes",
			entities: { Note },
			repositories: { Notes },
		}).describe();

		expect(JSON.stringify(description)).toContain(
			'"provider":{"kind":"provider","name":"audit","options":{"label":"notes"}}',
		);
	});
});

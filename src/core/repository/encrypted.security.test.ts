import { describe, expect, test } from "bun:test";
import { aesGcmCipher, type Cipher } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "../../index";

const cipher = aesGcmCipher({
	keys: { a: btoa("k".repeat(32)) },
	current: "a",
});
const provided = (
	provider: ReturnType<typeof inMemoryProvider>,
	options: object,
	runtime: { cipher: Cipher } = { cipher },
) => {
	class Person extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string, notes: ctx.string })),
		{ name: "Person", change: ["notes"], ...options },
	) {}
	return applicationOf({
		name: "people",
		provider,
		runtime,
		entities: { Person },
		repositories: {
			People: repositoryOf({
				entity: Person,
				actions: ["create", "findById", "findMany", "findPage", "patch"],
			}),
		},
	});
};
const moving = { encrypted: ["notes"], acceptPlain: ["notes"] };

describe("SEC-132: a text in clear with the start of an encrypted value", () => {
	for (const text of [
		"afora:enc:",
		"afora:enc:1:a:AAAA",
		"afora:enc:9:a",
		`afora:enc:1:a b:${"A".repeat(60)}`,
	]) {
		test(`${JSON.stringify(text.slice(0, 24))} is read and moved as any other (SEC-132)`, async () => {
			const provider = inMemoryProvider();
			const before = provided(provider, {});
			await before.repositories.People.create({ name: "Ana", notes: "fine" });
			const { id } = await before.repositories.People.create({
				name: "Bia",
				notes: text,
			});
			const app = provided(provider, moving);
			const { People } = app.repositories;
			const notes = async () =>
				(await People.findPage({ where: {}, limit: 10 })).items
					.map((item) => item.notes)
					.sort();
			expect(await notes()).toEqual([text, "fine"].sort());
			const { entities } = await app.migrate({ mode: "apply" });
			expect(entities.Person).toMatchObject({ upgraded: 2, invalid: [] });
			// Encrypted by now: it is read with nothing in clear accepted.
			const after = provided(provider, { encrypted: ["notes"] });
			expect((await after.repositories.People.findById(id))?.notes).toBe(text);
		});
	}

	test("one that has all an encrypted value does is refused, and told by the check (SEC-132)", async () => {
		const provider = inMemoryProvider();
		const text = `afora:enc:1:a:${"A".repeat(60)}`;
		const before = provided(provider, {});
		const { id } = await before.repositories.People.create({
			name: "Bia",
			notes: text,
		});
		const app = provided(provider, moving);
		const { People } = app.repositories;
		await expect(People.findById(id)).rejects.toMatchObject({
			name: "InvalidRepositoryData",
		});
		const { entities } = await app.migrate({ mode: "check" });
		expect(entities.Person?.invalid).toHaveLength(1);
		const told = JSON.stringify(entities.Person?.invalid);
		expect(told).toContain("a text somebody wrote in that form");
		expect(told).not.toContain(text);
		await People.patch(id, { notes: "fine" });
		expect((await People.findById(id))?.notes).toBe("fine");
	});

	test("a damaged value, or one of a key that is gone, is not taken for a text (SEC-132)", async () => {
		const provider = inMemoryProvider();
		const app = provided(provider, moving);
		await app.repositories.People.create({ name: "Ana", notes: "" });
		const other = {
			cipher: aesGcmCipher({
				keys: { b: btoa("o".repeat(32)) },
				current: "b",
			}),
		};
		const lost = provided(provider, moving, other);
		await expect(
			lost.repositories.People.findMany({ where: {} }),
		).rejects.toMatchObject({ name: "InvalidRepositoryData" });
		const { entities } = await lost.migrate({ mode: "apply" });
		expect(entities.Person).toMatchObject({ upgraded: 0 });
		expect(entities.Person?.invalid).toHaveLength(1);
	});
});

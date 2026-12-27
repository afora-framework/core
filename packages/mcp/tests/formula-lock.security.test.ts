import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Connected, connect, makeProject, removeProject } from "./project";

// The server holds a spec to the formulas its lock accepted, as `afora check`
// does: one that is not the same is told, and nothing is written or generated.

const opened: { dir: string; client: Connected }[] = [];
afterEach(async () => {
	for (const { dir, client } of opened.splice(0)) {
		await client.close();
		await removeProject(dir);
	}
});

type Json = Record<string, unknown>;

/** The formula of a package: one use case, that `access` says who may call. */
const entryOf = (access: Json, version = "1.0.0"): Json => ({
	name: "findable",
	version,
	gives: {
		useCases: {
			find: {
				plugin: "list",
				route: { method: "get", path: "/found" },
				access,
			},
		},
	},
});
const ACCEPTED = entryOf({ scopes: ["staff"] });

const SPEC = {
	version: 1,
	name: "shop",
	provider: "inMemory",
	entities: { Item: { fields: { title: "text" }, formulas: ["findable"] } },
	repositories: { Items: { entity: "Item" } },
	commands: {
		Shop: {
			resources: {
				Items: {
					path: "/items",
					actions: ["get"],
					access: { get: { public: true } },
				},
			},
		},
	},
};
const lockOf = (entry: Json | undefined) =>
	JSON.stringify({
		lockVersion: 1,
		entities: {},
		...(entry
			? {
					formulas: {
						findable: {
							...entry,
							module: "found",
							export: "F",
							package: "found",
						},
					},
				}
			: {}),
	});

async function project(installed: Json, lock: string | undefined) {
	const dir = await makeProject({
		"afora.json": JSON.stringify(SPEC),
		"package.json": JSON.stringify({
			name: "shop",
			dependencies: { found: "*" },
		}),
		"node_modules/found/package.json": JSON.stringify({
			name: "found",
			version: "1.0.0",
			afora: { formulas: [{ ...installed, module: "found", export: "F" }] },
		}),
		...(lock === undefined ? {} : { "afora.lock.json": lock }),
	});
	const client = await connect({ project: dir });
	opened.push({ dir, client });
	const call = async (name: string, args: Json = {}) =>
		(await client.call(name, args)).data as Json & {
			issues: { code: string; message: string }[];
			warnings: { code: string }[];
		};
	return {
		dir,
		call,
		onDisk: () => readFileSync(join(dir, "afora.json"), "utf8"),
		generated: () => existsSync(join(dir, "src/domain")),
	};
}

const upsert = { ops: { entities: { Item: { fields: { note: "text" } } } } };

describe("the lock of the formulas, in the MCP server", () => {
	for (const [what, installed] of [
		["the same version", entryOf({ public: true })],
		["another version", entryOf({ public: true }, "1.1.0")],
	] as const) {
		test(`SEC-135: a formula that changed under ${what} is refused before a write and before code`, async () => {
			const { call, onDisk, generated } = await project(
				installed,
				lockOf(ACCEPTED),
			);
			const checked = await call("afora_spec_validate");
			expect(checked).toMatchObject({
				valid: false,
				issues: [{ code: "formula_version_changed" }],
			});
			expect(checked.issues[0]?.message).toContain("public");
			expect(checked.issues[0]?.message).toContain(
				"afora upgrade-formula findable",
			);
			expect(await call("afora_generate")).toMatchObject({
				generated: false,
				issues: [{ code: "formula_version_changed" }],
			});
			expect(generated()).toBe(false);
			const before = onDisk();
			expect(await call("afora_spec_upsert", upsert)).toMatchObject({
				written: false,
				issues: [{ code: "formula_version_changed" }],
			});
			expect(onDisk()).toBe(before);
		});
	}

	test("SEC-135: a write that takes the formula away is not held back", async () => {
		const { call, onDisk } = await project(
			entryOf({ public: true }),
			lockOf(ACCEPTED),
		);
		const { formulas: _, ...Item } = SPEC.entities.Item;
		const answer = await call("afora_spec_write", {
			spec: { ...SPEC, entities: { Item } },
		});
		expect(answer).toMatchObject({ written: true });
		expect(onDisk()).not.toContain("findable");
	});

	test("SEC-135: the one accepted is valid, and one not recorded is a warning", async () => {
		const same = await project(ACCEPTED, lockOf(ACCEPTED));
		expect(await same.call("afora_spec_validate")).toMatchObject({
			valid: true,
			warnings: [],
		});
		const none = await project(ACCEPTED, undefined);
		expect(await none.call("afora_spec_validate")).toMatchObject({
			valid: true,
			warnings: [{ code: "formula_not_recorded" }],
		});
	});

	test("SEC-135: a lock that cannot be read, or is out of the project, is told and not quoted", async () => {
		const broken = await project(ACCEPTED, "{");
		const told = await broken.call("afora_spec_validate");
		expect(told.issues).toMatchObject([{ code: "invalid_lock" }]);
		expect(told.issues[0]?.message).not.toContain(broken.dir);

		const outside = await makeProject({ "secret.json": lockOf(ACCEPTED) });
		try {
			const linked = await project(ACCEPTED, undefined);
			symlinkSync(
				join(outside, "secret.json"),
				join(linked.dir, "afora.lock.json"),
			);
			expect(await linked.call("afora_spec_validate")).toMatchObject({
				valid: false,
				issues: [{ code: "invalid_lock" }],
			});
		} finally {
			await removeProject(outside);
		}
	});

	test("SEC-135: what only reads the spec still answers", async () => {
		const { dir, call } = await project(
			entryOf({ public: true }),
			lockOf(ACCEPTED),
		);
		writeFileSync(join(dir, "old.json"), JSON.stringify(SPEC));
		expect(await call("afora_diff", { before: "old.json" })).not.toHaveProperty(
			"issues",
		);
		expect(await call("afora_diagram")).toHaveProperty("diagram");
	});
});

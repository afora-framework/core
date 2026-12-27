import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Spec, specWarnings } from "@afora/codegen";
import { ticketSalesSpec } from "../../codegen/tests/fixtures";
import { receiptOf, type WriteOutcome } from "../src/receipt";
import { type Connected, connect, makeProject, removeProject } from "./project";

const EXAMPLE = resolve(import.meta.dir, "../../../examples/agent-built");
const specAt = (path: string): Spec =>
	JSON.parse(readFileSync(join(EXAMPLE, path), "utf8"));
const CHECKED = {
	ran: true,
	ok: true,
	diagnostics: [],
	otherErrors: 0,
} as const;

/** The receipt of `spec`, written and generated with a clean type check. */
const receipt = (
	spec: unknown,
	generated: Partial<NonNullable<WriteOutcome["generated"]>> = {},
) =>
	receiptOf({
		written: true,
		valid: true,
		generated: {
			spec: spec as Spec,
			extended: {},
			warnings: specWarnings(spec),
			typecheck: CHECKED,
			...generated,
		},
	});

const tokens = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4);

describe("the receipt lists what the spec declares (#464)", () => {
	test("the reference spec of brief 2 (#464)", () => {
		expect(receipt(specAt("afora.json"))).toEqual({
			routes: [
				{
					operation: "Accounts.register",
					method: "POST",
					path: "/api/organizers",
					status: 201,
					access: "public",
				},
				{
					operation: "Accounts.login",
					method: "POST",
					path: "/api/sessions",
					status: 200,
					access: "public",
				},
				{
					operation: "BoxOffice.createEvent",
					method: "POST",
					path: "/api/events",
					status: 201,
					access: "authenticated",
					owner: "organizer",
				},
				{
					operation: "BoxOffice.getEvent",
					method: "GET",
					path: "/api/events/{id}",
					status: 200,
					access: "authenticated",
					owner: "organizer",
				},
				{
					operation: "BoxOffice.updateEvent",
					method: "PATCH",
					path: "/api/events/{id}",
					status: 200,
					access: "authenticated",
					owner: "organizer",
				},
				{
					operation: "BoxOffice.buyTicket",
					method: "POST",
					path: "/api/events/{eventId}/tickets",
					status: 201,
					access: "public",
				},
			],
			transaction: { Accounts: true, BoxOffice: true },
			conflicts: {
				unique: ["Organizer.email", "Event.slug"],
				exceptions: ["EmailTaken"],
			},
			masked: ["Organizer.password"],
			warnings: [],
			next: "done",
		});
	});

	test("a recorded spec of brief 3: the owner, the commands in a transaction and the 409s as declared (#464)", () => {
		const spec = specAt(
			"runs/2026-12-15T03-30-32-claude-sonnet-5-5-b3-memory-2/afora.json",
		);
		const given = receipt(spec);
		expect(given.routes).toHaveLength(6);
		expect(
			given.routes?.filter((route) => route.owner).map((route) => route.access),
		).toEqual(["authenticated", "authenticated", "authenticated"]);
		expect(given.transaction).toEqual(
			Object.fromEntries(
				Object.entries(spec.commands ?? {}).map(([name, command]) => [
					name,
					command.transaction === true,
				]),
			),
		);
		expect(given.conflicts?.unique).toContain("Organizer.email");
		expect(given.masked).toEqual(["Organizer.password"]);
		expect(given.next).toBe("done");
	});

	test("every recorded run: short, only names of the spec, never the word safe (#464)", () => {
		let runs = 0;
		for (const run of readdirSync(join(EXAMPLE, "runs"))) {
			let spec: Spec;
			try {
				spec = specAt(`runs/${run}/afora.json`);
			} catch {
				continue;
			}
			runs++;
			const given = receipt(spec);
			expect(tokens(given)).toBeLessThanOrEqual(300);
			expect(JSON.stringify(given)).not.toMatch(/safe|secure|guarantee/i);
			const operations = Object.entries(spec.commands ?? {}).flatMap(
				([command, { useCases }]) =>
					Object.keys(useCases ?? {}).map(
						(operation) => `${command}.${operation}`,
					),
			);
			for (const route of given.routes ?? [])
				expect(operations).toContain(route.operation);
			for (const key of [
				...(given.masked ?? []),
				...(given.conflicts?.unique ?? []),
			])
				expect(Object.keys(spec.entities ?? {})).toContain(
					key.split(".")[0] as string,
				);
		}
		expect(runs).toBeGreaterThan(100);
	});

	test("sensitive and unique keys come from the options, the properties, the plugins and the fields in place (#464)", () => {
		const given = receipt({
			version: 1,
			properties: { Secret: { base: "password" }, Handle: { base: "slug" } },
			blueprints: { Card: { fields: { pin: "Secret" } } },
			records: { Note: { fields: { body: "text" }, sensitive: ["body"] } },
			entities: {
				User: {
					fields: {
						handle: "Handle",
						old: "password[]?",
						handles: "Handle[]",
						profile: { fields: { code: { type: "Secret" } } },
						method: {
							variant: {
								key: "kind",
								of: { card: { fields: { pin: "password" } }, pix: "Pix" },
							},
						},
					},
					plugins: ["authenticatable"],
				},
				Draft: { fields: { slug: "slug" } },
			},
			repositories: { Users: { entity: "User", actions: ["create"] } },
		});
		expect(given.masked).toEqual([
			"User.old",
			"User.profile.code",
			"User.method.pin",
			"User.password",
			"Note.body",
			"Card.pin",
		]);
		// Draft has no repository: nothing refuses a duplicate.
		expect(given.conflicts).toEqual({
			unique: ["User.handle", "User.email"],
			exceptions: [],
		});
	});

	test("a unique key is no 409 when an output gives its exception another status (#464)", () => {
		const spec = structuredClone(specAt("afora.json")) as unknown as {
			outputs: { Api: { statuses: Record<string, number> } };
		};
		spec.outputs.Api.statuses.RepositoryUniqueViolation = 422;
		expect(receipt(spec).conflicts).toEqual({
			unique: [],
			exceptions: ["EmailTaken"],
		});
	});

	test("an output whose sink is not HTTP gives operations with no method, path or status (#464)", () => {
		const spec = structuredClone(specAt("afora.json")) as unknown as {
			outputs: Record<string, unknown>;
		};
		spec.outputs.Agent = {
			commands: ["Accounts"],
			pipe: [{ sink: "mcpTools" }],
		};
		const routes = receipt(spec).routes ?? [];
		expect(routes.filter((route) => route.output === "Agent")).toEqual([
			{ operation: "Accounts.register", output: "Agent", access: "public" },
			{ operation: "Accounts.login", output: "Agent", access: "public" },
		]);
		expect(routes.filter((route) => route.output === "Api")).toHaveLength(6);
	});

	test("what an output serves from a spec it extends is in it, and what it does not serve is not (#464)", () => {
		const { outputs, commands, ...base } = specAt("afora.json") as Spec & {
			commands: NonNullable<Spec["commands"]>;
			outputs: NonNullable<Spec["outputs"]>;
		};
		const { Api } = outputs;
		const given = receipt(
			{
				version: 1,
				extends: ["./lib/afora.json"],
				outputs: { Api: { ...Api, commands: ["Accounts"] } },
			},
			{
				extended: {
					"./lib/afora.json": { spec: { ...base, commands } as Spec },
				},
			},
		);
		expect(given.routes?.map((route) => route.operation)).toEqual([
			"Accounts.register",
			"Accounts.login",
		]);
		expect(given.transaction).toEqual({ Accounts: true });
		expect(given.masked).toEqual(["Organizer.password"]);
	});

	test("the warnings that remain, by code and path (#464)", () => {
		expect(receipt(ticketSalesSpec).warnings).toEqual([
			"read_then_write_without_transaction at commands.Sales.useCases.buy",
		]);
	});
});

test("a tenant taken from a header is a warning to fix or leave, never done (#352)", () => {
	const given = receipt({
		version: 1,
		entities: { Page: { fields: { siteId: "string" } } },
		repositories: {
			Pages: {
				entity: "Page",
				actions: ["findPage"],
				scope: { key: "siteId", context: "site" },
			},
		},
		useCases: { ListPages: { generic: "list", repository: "Pages" } },
		commands: { Site: { useCases: { list: "ListPages" } } },
		outputs: {
			Api: {
				commands: ["Site"],
				pipe: [
					{
						sink: "hono",
						options: { context: { headers: { site: "x-site" } } },
					},
				],
			},
		},
	});
	expect(given.warnings).toEqual([
		"tenant_from_header at commands.Site.useCases.list",
	]);
	expect(given.next).toContain("Fix or, if meant, leave");
});

describe("`next` is done only when there is nothing left to do (#464)", () => {
	const spec = specAt("afora.json");
	const diagnostic = {
		file: "src/domain/a.ts",
		line: 1,
		column: 1,
		code: "TS1",
		message: "x",
	};

	test("nothing written, or nothing generated: only the next step (#464)", () => {
		expect(receiptOf({ written: false, valid: false })).toEqual({
			next: "Fix the issues and write again: nothing was written.",
		});
		const failed = receiptOf({ written: true, valid: true });
		expect(Object.keys(failed)).toEqual(["next"]);
		expect(failed.next).toContain("no code was generated");
	});

	test("a spec that breaks one that extends it, a type check that did not run, and diagnostics are not done (#464)", () => {
		const generated = {
			spec,
			extended: {},
			warnings: [],
			typecheck: CHECKED,
		};
		expect(
			receiptOf({ written: true, valid: false, generated }).next,
		).toContain("the specs that extend this one");
		expect(
			receipt(spec, { typecheck: { ran: false, reason: "No tsconfig.json." } })
				.next,
		).toBe(
			"Type-check the project, which was not done here: No tsconfig.json.",
		);
		expect(
			receipt(spec, {
				typecheck: { ...CHECKED, ok: false, diagnostics: [diagnostic] },
			}).next,
		).toContain("generation.typecheck");
		expect(
			receipt(spec, { typecheck: { ...CHECKED, otherErrors: 2 } }).next,
		).toContain("2 error(s) outside the generated files");
	});
});

describe("`next` asks for a look at what the receipt reports (#464)", () => {
	const REVIEW =
		"Fix or, if meant, leave each of `warnings` and `notes`; then it is done.";
	// biome-ignore lint/suspicious/noExplicitAny: a spec the tests change
	const changed = (change: (spec: any) => void) => {
		const spec = structuredClone(specAt("afora.json"));
		change(spec);
		return receipt(spec);
	};

	test("guarded operations with no auth in the output (#464)", () => {
		const given = changed((spec) => {
			delete spec.outputs.Api.pipe[0].options.auth;
		});
		expect(given.notes?.[0]).toContain('have no "auth"');
		expect(given.next).toBe(REVIEW);
	});

	test("an operation that lost its access (#464)", () => {
		const given = changed((spec) => {
			delete spec.useCases.GetEvent.access;
		});
		expect(given.notes?.[0]).toContain("BoxOffice.getEvent declare no access");
		expect(given.next).toBe(REVIEW);
	});

	test("a warning that remains (#464)", () => {
		const given = receipt(ticketSalesSpec);
		expect(given.warnings).toHaveLength(1);
		expect(given.next).toBe(REVIEW);
	});

	test("an operation with no owner beside others of its entity that have one, unless it asks for scopes (#464)", () => {
		const given = changed((spec) => {
			delete spec.useCases.GetEvent.options.owner;
		});
		expect(given.notes).toEqual([
			'Event: BoxOffice.getEvent declare(s) no "owner", and BoxOffice.createEvent, BoxOffice.updateEvent do(es).',
		]);
		expect(given.next).toBe(REVIEW);
		const scoped = changed((spec) => {
			delete spec.useCases.GetEvent.options.owner;
			spec.useCases.GetEvent.access = { scopes: ["admin"] };
		});
		expect(scoped).not.toHaveProperty("notes");
		expect(scoped.next).toBe("done");
	});

	test("a command no output serves is noted and is done (#464)", () => {
		const given = changed((spec) => {
			spec.outputs.Api.commands = ["BoxOffice"];
		});
		expect(given.notes?.[0]).toContain("No output serves");
		expect(given.next).toBe("done");
	});

	test("the specs that extend the one written are generated next (#464)", () => {
		const generated = {
			spec: specAt("afora.json"),
			extended: {},
			warnings: [],
			typecheck: CHECKED,
		};
		expect(
			receiptOf({
				written: true,
				valid: true,
				generated,
				dependents: ["afora.json"],
			}).next,
		).toBe(
			'Call afora_generate with {"spec":"afora.json"}, whose code is older than this spec; then it is done.',
		);
	});
});

describe("the receipt of a write (#464)", () => {
	let opened: { dir: string; client: Connected }[] = [];
	afterEach(async () => {
		for (const { dir, client } of opened) {
			await client.close();
			await removeProject(dir);
		}
		opened = [];
	});
	const setup = async (files: Record<string, string> = {}) => {
		const dir = await makeProject(files);
		const client = await connect({ project: dir, discover: false });
		opened.push({ dir, client });
		return client;
	};

	test("comes back beside `generation` with generate: true, and not without (#464)", async () => {
		const client = await setup();
		const plain = await client.call("afora_spec_write", {
			spec: ticketSalesSpec,
		});
		expect(plain.data).not.toHaveProperty("receipt");
		const { data } = await client.call("afora_spec_write", {
			spec: ticketSalesSpec,
			generate: true,
		});
		expect(data.generation.typecheck.ok).toBe(true);
		// The fixture checks a limit with no transaction: its warning remains.
		expect(data.receipt.next).toStartWith("Fix or, if meant, leave");
		expect(data.receipt.conflicts.unique).toEqual(["User.email"]);
		const alone = await client.call("afora_generate", {
			typecheck: false,
		});
		expect(alone.data).not.toHaveProperty("receipt");
	}, 30_000);

	test("a type check that covers no generated file, and a spec another one extends, are not done (#464)", async () => {
		const lib = { version: 1, entities: { Note: { fields: { a: "text" } } } };
		const other = { version: 1, entities: { Tag: { fields: { a: "text" } } } };
		const client = await setup({
			"afora.json": JSON.stringify({
				version: 1,
				extends: ["./lib/afora.json", "./src/lib/afora.json"],
			}),
			"lib/afora.json": JSON.stringify(lib),
			"src/lib/afora.json": JSON.stringify(other),
			"src/a.ts": "export {};\n",
		});
		// The tsconfig of the project includes src, and not lib/src.
		const outside = await client.call("afora_spec_write", {
			spec: lib,
			path: "lib/afora.json",
			generate: true,
		});
		expect(outside.data.generation.typecheck).toEqual({
			...CHECKED,
			uncovered: true,
		});
		expect(outside.data.receipt.next).toContain("Include output.dir");
		const covered = await client.call("afora_spec_write", {
			spec: other,
			path: "src/lib/afora.json",
			generate: true,
		});
		expect(covered.data.generation.typecheck).not.toHaveProperty("uncovered");
		expect(covered.data.receipt.next).toBe(
			'Call afora_generate with {"spec":"afora.json"}, whose code is older than this spec; then it is done.',
		);
	}, 60_000);

	test("says the next step when nothing was written or the generation is refused (#464)", async () => {
		const client = await setup({ "src/domain/index.ts": "export {};\n" });
		const invalid = await client.call("afora_spec_write", {
			spec: { version: 1, entities: { A: {} } },
			generate: true,
		});
		expect(invalid.data.written).toBe(false);
		expect(invalid.data.receipt).toEqual({
			next: "Fix the issues and write again: nothing was written.",
		});
		const refused = await client.call("afora_spec_write", {
			spec: ticketSalesSpec,
			generate: true,
		});
		expect(refused.data.written).toBe(true);
		expect(refused.data.generation.generated).toBe(false);
		expect(Object.keys(refused.data.receipt)).toEqual(["next"]);
		expect(refused.data.receipt.next).not.toBe("done");
	});
});

import { describe, expect, test } from "bun:test";
import { chunksOfSpec } from "../src/chunks";

const root = new URL("../../../", import.meta.url).pathname;

const EXAMPLES = [
	"examples/team/afora.json",
	"examples/rental/afora.json",
	"examples/blog/afora.json",
	"examples/store/afora.json",
	"examples/agent-built/afora.json",
	"examples/interop/quickstart.afora.json",
	"examples/interop/recipes/direct-upload.afora.json",
];

const specOf = (path: string) => Bun.file(`${root}${path}`).json();

/** Every literal planted carries this mark; the names of the spec do not. */
const MARK = "S3CR3T";

const planted = {
	provider: "inMemory",
	properties: {
		Code: {
			base: "string",
			with: { default: `${MARK}-default`, pattern: `${MARK}-pattern` },
		},
		Plan: { enum: ["pro", "free"], default: "pro" },
		Token: { enum: [`${MARK}-token`] },
	},
	blueprints: {
		Login: {
			fields: {
				password: "password",
				apiKey: "Token",
				pin: { enum: [`${MARK}-pin`], default: `${MARK}-pin` },
			},
		},
	},
	entities: {
		Account: {
			fields: {
				apiKey: "Token",
				pin: "string",
				code: "Code",
				plan: "Plan",
				kind: { enum: [`${MARK}-kind`], default: `${MARK}-kind` },
				name: "string",
			},
			sensitive: ["apiKey", "pin", "kind"],
		},
	},
	repositories: {
		Accounts: { entity: "Account", actions: ["findById", "create"] },
	},
	exceptions: { No: { layer: "use-case", message: "No." } },
	useCases: {
		Make: {
			generic: "create",
			repository: "Accounts",
			options: { values: { name: { value: `${MARK}-option` } } },
		},
		Enter: {
			input: { fields: { pin: "string", id: "id" } },
			response: { fields: { ok: "boolean" } },
			dependencies: { accounts: "Accounts" },
			errors: ["No"],
			implementation: {
				steps: [
					{ find: "accounts.findById", by: "$input.id", as: "a" },
					{ ensure: { eq: ["$a.name", `${MARK}-expression`] }, error: "No" },
					{
						create: "accounts",
						value: { name: `${MARK}-literal`, apiKey: `${MARK}-key` },
					},
					{ return: { ok: `${MARK}-return` } },
				],
			},
		},
	},
	services: { mail: { import: `./${MARK}.ts#mail` } },
	jobs: { send: { run: "Enter" } },
	schedules: {
		nightly: { job: "send", every: { hours: 1 }, input: { id: `${MARK}-in` } },
	},
	commands: { Entry: { useCases: { enter: "Enter" } } },
	outputs: {
		Api: {
			pipe: [{ sink: "hono", options: { docs: { path: `/${MARK}` } } }],
			commands: ["Entry"],
		},
	},
};

describe("chunksOfSpec", () => {
	test("gives the chunks of every example, the same each time (#396)", async () => {
		for (const path of EXAMPLES) {
			const chunks = chunksOfSpec(await specOf(path));
			expect(chunks.length).toBeGreaterThan(0);
			expect(chunksOfSpec(await specOf(path))).toEqual(chunks);
			const ids = new Set(chunks.map((chunk) => chunk.id));
			expect(ids.size).toBe(chunks.length);
			for (const chunk of chunks) {
				expect(chunk.refs.filter((ref) => !ids.has(ref))).toEqual([]);
			}
		}
	});

	test("keeps the chunks of examples/team (#396)", async () => {
		expect(
			chunksOfSpec(await specOf("examples/team/afora.json")),
		).toMatchSnapshot();
	});

	test("reads the fields of a spec written short (#396)", async () => {
		const chunks = chunksOfSpec(planted);
		const textOf = (id: string) =>
			chunks.find((chunk) => chunk.id === id)?.text as string;
		expect(textOf("entity:Account")).toContain("field name: string");
		expect(textOf("useCase:Enter")).toContain("dependency accounts:");
		expect(textOf("useCase:Enter")).toContain("error: No");
		expect(textOf("useCase:Enter")).toContain("step 1: find accounts.findById");
		expect(textOf("useCase:Make")).toContain("generic: create");
		expect(textOf("schedule:nightly")).toContain("every: 1 hours");
		expect(textOf("entity:Account")).toContain("field pin: string, sensitive");
		expect(textOf("blueprint:Login")).toContain(
			"field password: password, sensitive",
		);
	});

	test("says no value the spec holds (#396)", () => {
		const chunks = chunksOfSpec(planted);
		expect(chunks.length).toBeGreaterThan(10);
		expect(
			JSON.stringify(chunks).match(
				new RegExp(`[^"\\\\ ]*${MARK}[^"\\\\ ]*`, "g"),
			),
		).toBeNull();
	});

	test("gives [] for what is not a spec (#396)", () => {
		expect(chunksOfSpec({})).toEqual([]);
		expect(chunksOfSpec(null)).toEqual([]);
	});
});

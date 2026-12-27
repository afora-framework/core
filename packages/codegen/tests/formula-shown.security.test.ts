import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type CodegenEvent, linesOf, main } from "../src/main";

// What a formula of a package gives is shown whole before it is accepted, and
// none of its text reaches a terminal or a log as anything but text.

const base = join(import.meta.dir, ".tmp");
mkdirSync(base, { recursive: true });
const root = mkdtempSync(join(base, "formula-shown-"));
afterAll(() => rmSync(root, { recursive: true }));

// biome-ignore lint/suspicious/noExplicitAny: specs and entries are edited as data
type Any = any;

const open = { public: true };
const FORMULA: Any = {
	name: "signable",
	version: "1.0.0",
	module: "signs",
	export: "Signs",
	recordPlugins: ["authenticatable"],
	sensitive: { password: "signs in" },
	gives: {
		useCases: {
			enter: {
				plugin: "login",
				options: {
					token: {
						secret: { env: "JWT" },
						scopes: ["admin", "billing"],
					},
				},
				route: { method: "post", path: "/enter" },
				access: open,
			},
			join: {
				plugin: "register",
				options: { values: { roles: ["admin"] } },
				route: { method: "post", path: "/join" },
				access: open,
			},
			find: {
				plugin: "list",
				options: {
					maxLimit: 10,
					owner: { key: "id", context: "userId" },
				},
				route: { method: "get", path: "/find" },
				access: { context: { userId: "subject" } },
			},
		},
	},
};
const specWith = (formulas?: string[]): Any => ({
	version: 1,
	name: "desk",
	provider: "inMemory",
	entities: {
		User: {
			fields: {
				name: "text",
				roles: { type: "string", list: true, optional: true },
			},
			change: ["name"],
			...(formulas ? { formulas } : {}),
		},
	},
	repositories: { Users: { entity: "User" } },
	commands: {
		Desk: {
			resources: {
				Users: { path: "/users", actions: ["get"], access: { get: open } },
			},
		},
	},
});

let count = 0;
/** Runs `command` over `spec` in a directory of its own. */
async function run(
	command: string[],
	spec: Any,
	{ formula = FORMULA, lock }: { formula?: Any; lock?: Any } = {},
) {
	const dir = join(root, String(count++));
	mkdirSync(dir);
	const file = join(dir, "afora.json");
	const catalog = join(dir, "catalog.ts");
	writeFileSync(file, JSON.stringify(spec));
	writeFileSync(
		catalog,
		`export const formulas = ${JSON.stringify([formula])};`,
	);
	if (lock) writeFileSync(join(dir, "afora.lock.json"), JSON.stringify(lock));
	const events: CodegenEvent[] = [];
	const code = await main(
		[...command, file, "--formulas", catalog, "--no-discover"],
		{ reporter: (event) => void events.push(event) },
	);
	return {
		code,
		events,
		text: events
			.flatMap(linesOf)
			.map((line) => line.text)
			.join("\n"),
		written: () => JSON.parse(readFileSync(file, "utf8")),
	};
}

const ADD = ["add", "signable", "--to", "User", "--dry"];

describe("the options of the use cases of a formula", () => {
	test("SEC-136: add shows them, and first those that give rights", async () => {
		const { text } = await run(ADD, specWith());
		const [first = "", rest = ""] = text.split('signable 1.0.0 gives "User":');
		expect(first).toContain(
			'! GRANTS: POST /users/enter (Desk.enter) gives rights by token.scopes ["admin","billing"].',
		);
		expect(first).toContain(
			'! SETS: POST /users/join (Desk.join) writes "roles" ["admin"], whatever the caller sends.',
		);
		expect(rest).toContain(
			'POST /users/enter, anyone may call it; made by login with token {"scopes":["admin","billing"],"secret":{"env":"JWT"}}',
		);
		expect(rest).toContain('made by register with values {"roles":["admin"]}');
		expect(rest).toContain(
			'made by list with owner {"key":"id","context":"userId"}, maxLimit 10',
		);
	});

	test("SEC-136: the JSON of add has them too", async () => {
		const { text } = await run([...ADD, "--format", "json"], specWith());
		const [{ attention, gives }] = JSON.parse(text).formulas;
		expect(attention.join("\n")).toContain("GRANTS: ");
		expect(attention.join("\n")).toContain("SETS: ");
		expect(JSON.stringify(gives)).toContain("made by register with values");
	});

	test("SEC-136: explain shows them after", async () => {
		const { text } = await run(["explain", "User"], specWith(["signable"]));
		expect(text).toContain(
			'made by login with token {"scopes":["admin","billing"]',
		);
		expect(text).toContain('made by register with values {"roles":["admin"]}');
		expect(text).toContain("made by list with owner");
	});

	test("SEC-136: a part no command serves has them, for the spec that will", async () => {
		const spec = specWith();
		spec.commands = {};
		const { text } = await run(ADD, spec);
		expect(text).toContain(
			'no command of this spec serves it; made by register with values {"roles":["admin"]}',
		);
	});
});

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Connected, connect, removeProject } from "./project";
import { appSpec, link, workspace } from "./workspace";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

async function open(options: Parameters<typeof workspace>[0] = {}) {
	const { dir, outside } = await workspace(options);
	projects.push(dir, outside);
	const client = await connect({ project: dir });
	clients.push(client);
	return { dir, outside, client };
}

const codes = (issues: { code: string; path: (string | number)[] }[]) =>
	issues.map(({ code, path }) => `${code}@${path.join(".")}`);

describe("an extends that cannot be resolved", () => {
	const missing = (ref: string) => ({
		version: 1,
		name: "shop",
		extends: [ref],
		blueprints: {
			Order: { fields: { address: "Address", note: "string" } },
			Invoice: { fields: { order: "Order", address: "Address" } },
		},
	});

	test("afora_spec_validate reports one invalid_extends on the entry and no unknown_type (#278)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_validate", {
			spec: missing("no-such-package"),
		});
		expect(result.data.valid).toBe(false);
		expect(codes(result.data.issues)).toEqual(["invalid_extends@extends.0"]);
		expect(result.data.issues[0].message).toContain("no-such-package");
	});

	test("the issue sits on the index of the entry that failed and carries the loader's message (#278)", async () => {
		const { client } = await open({
			files: { "shared/afora.json": JSON.stringify({ version: 1 }) },
		});
		const result = await client.call("afora_spec_validate", {
			spec: {
				...missing("./shared"),
				extends: ["./shared", "no-such-package"],
			},
		});
		expect(codes(result.data.issues)).toEqual(["invalid_extends@extends.1"]);
		expect(result.data.issues[0].message).toContain(
			'Cannot find the package "no-such-package"',
		);
	});

	test("a package outside the node_modules of the project says why, once (#278)", async () => {
		const { dir, outside, client } = await open();
		await writeFile(
			join(outside, "package.json"),
			JSON.stringify({
				name: "@acme/out",
				exports: { "./afora.json": "./afora.json" },
			}),
		);
		await writeFile(
			join(outside, "afora.json"),
			JSON.stringify({
				version: 1,
				blueprints: { Address: { fields: { a: "string" } } },
			}),
		);
		await link(dir, "@acme/out", outside);
		const result = await client.call("afora_spec_validate", {
			spec: missing("@acme/out"),
		});
		expect(codes(result.data.issues)).toEqual(["invalid_extends@extends.0"]);
		expect(result.data.issues[0].message).toContain("@acme/out");
	});

	test("an extends that leaves the project is reported once by the boundary, with no unknown_type (#278)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_validate", {
			spec: missing("../../outside/afora.json"),
		});
		const found = codes(result.data.issues);
		expect(found.filter((code) => code.startsWith("unknown_type"))).toEqual([]);
		expect(found.filter((code) => code.endsWith("@extends.0"))).toEqual([
			"outside_project@extends.0",
		]);
	});

	test("afora_spec_write answers the same issue and writes nothing (#278)", async () => {
		const { dir, client } = await open();
		const before = await readFile(join(dir, "afora.json"), "utf8");
		const result = await client.call("afora_spec_write", {
			spec: missing("no-such-package"),
		});
		expect(result.data.written).toBe(false);
		expect(codes(result.data.issues)).toEqual(["invalid_extends@extends.0"]);
		expect(await readFile(join(dir, "afora.json"), "utf8")).toBe(before);
	});

	test("a spec that extends something valid still reports a real unknown_type (#278)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_validate", {
			spec: { ...appSpec, blueprints: { Order: { fields: { x: "Nope" } } } },
		});
		expect(codes(result.data.issues)).toContain(
			"unknown_type@blueprints.Order.fields.x.type",
		);
		expect(codes(result.data.issues).join()).not.toContain("invalid_extends");
	});
});

import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import { contractsDocumentOf } from "@afora/core/adapters";
import { Value } from "typebox/value";
import { generate, generateClient, type Spec, validateSpec } from "../src";

const SCHEMA = JSON.parse(
	await readFile(resolve(import.meta.dir, "../afora.schema.json"), "utf8"),
);

const std = StdUseCases.context;

class Page extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{
		name: "Page",
		change: ["title"],
		versioned: true,
	},
) {}

/** The contracts an output serves for a versioned entity. */
function served(): Spec {
	const Pages = repositoryOf({
		entity: Page,
		actions: ["create", "findById", "update"],
	});
	const Site = commandOf({
		name: "Site",
		useCases: {
			update: std.update(Pages, {
				route: { method: "patch", path: "/pages/{id}" },
			}),
		},
	});
	const output = outputOf({ name: "Api", commands: [Site] });
	return contractsDocumentOf(output.operations, {
		contracts: {},
	}) as unknown as Spec;
}

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests change freely
type Any = any;
const textOf = (files: readonly { readonly contents: string }[]) =>
	files.map((file) => file.contents).join("\n");

describe("versioned in a spec", () => {
	test("the contracts carry it, and the client of a spec says it (#371)", () => {
		const document = served();
		const [contract] = Object.values(document.useCases ?? {}) as Any[];
		expect(contract.versioned).toBe(true);
		expect(Value.Check(SCHEMA, document)).toBe(true);
		expect(validateSpec(document)).toEqual([]);
		const client = generateClient(document);
		expect(client.issues).toEqual([]);
		expect(textOf(client.files)).toMatch(
			/contractOf\(\{[\s\S]*?versioned: true/,
		);
	});

	test("only a contract with an input version declares it (#371)", () => {
		const document = served() as Any;
		const name = Object.keys(document.useCases)[0] as string;
		const contract = document.useCases[name];
		const codes = (change: (spec: Any) => void) => {
			const copy = JSON.parse(JSON.stringify(document));
			change(copy.useCases[name]);
			return validateSpec(copy).map(
				(issue) => `${issue.code}@${issue.path.join(".")}`,
			);
		};
		const at = `useCases.${name}.versioned`;
		expect(codes((spec) => (spec.versioned = "yes"))).toEqual([
			`invalid_versioned@${at}`,
		]);
		expect(codes((spec) => delete spec.input.fields.version)).toEqual([
			`invalid_versioned@${at}`,
		]);
		expect(
			codes((spec) => {
				spec.implementation = { steps: [{ return: {} }] };
			}),
		).toContain(`invalid_versioned@${at}`);
		expect(codes((spec) => (spec.versioned = false))).toEqual([]);
		expect(contract.input.fields.version).toBeDefined();
	});

	test("a spec without it generates what it did (#371)", () => {
		const document = served() as Any;
		const plain = JSON.parse(JSON.stringify(document));
		for (const spec of Object.values(plain.useCases) as Any[]) {
			delete spec.versioned;
		}
		const off = JSON.parse(JSON.stringify(plain));
		for (const spec of Object.values(off.useCases) as Any[]) {
			spec.versioned = false;
		}
		const files = (spec: Spec) => textOf(generate(spec));
		const useCases = (spec: Spec) =>
			generate(spec).find((file) => file.path.endsWith("use-cases.ts"))
				?.contents as string;
		expect(useCases(document)).toContain("versioned: true");
		expect(useCases(plain)).not.toContain("versioned");
		expect(files(off)).toEqual(files(plain));
	});
});

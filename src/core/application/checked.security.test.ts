import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	blueprintOf,
	InvalidApplicationDeclaration,
	listOf,
	optionalOf,
	StringProperty,
	Url,
	useCaseOf,
} from "../../index";
import { COMPARED, checkedUseCase, NOT_COMPARED } from "./checked";

// biome-ignore lint/suspicious/noExplicitAny: declarations written by hand in many shapes
type Any = any;

const settings = {
	name: "AddSite",
	blueprint: blueprintOf((ctx) => ({ label: ctx.string })),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
	context: blueprintOf((ctx) => ({ userId: ctx.string, area: ctx.string })),
	access: { context: { userId: "subject" } },
	route: { method: "post", path: "/sites" },
};
const written = (changes: Record<string, unknown> = {}): Any =>
	class extends (useCaseOf({ ...settings, ...changes } as Any) as Any) {
		async execute() {
			return { ok: true };
		}
	};

/** The keys a class is refused for; none when it passes. */
function refused(UseCase: Any, declaration: Any): string[] {
	try {
		checkedUseCase(UseCase, declaration);
		return [];
	} catch (error) {
		expect(error).toBeInstanceOf(InvalidApplicationDeclaration);
		return (error as { details: { keys: string[] } }).details.keys;
	}
}

describe("SEC-76: what a use case written by hand must keep of its spec", () => {
	const limit = {
		max: 2,
		per: ["subject", "context.area"],
		window: { minutes: 1 },
	};

	test("SEC-76: limits left out, or others, are refused", () => {
		const declared = written({ limits: [limit] });
		expect(refused(written(), declared)).toEqual(["limits"]);
		expect(refused(declared, written())).toEqual(["limits"]);
		for (const change of [
			{ max: 3 },
			{ per: "subject" },
			{ window: { minutes: 2 } },
		]) {
			const other = written({ limits: [{ ...limit, ...change }] });
			expect(refused(other, declared)).toEqual(["limits"]);
		}
	});

	test("SEC-76: the same limits written another way pass, and so does a class that extends the base", () => {
		const daily = { max: 9, per: "subject", window: { days: 1 } };
		const declared = written({ limits: [limit, daily] });
		const again = {
			max: 2,
			per: ["context.area", "subject"],
			window: { seconds: 60 },
		};
		expect(
			refused(
				written({ limits: [{ ...daily, per: ["subject"] }, again] }),
				declared,
			),
		).toEqual([]);
		class Extending extends declared {}
		expect(refused(Extending, declared)).toEqual([]);
	});

	test("live topics left out, or others, are refused (#369)", () => {
		const route = { method: "get", path: "/sites" };
		const following = (...topics: string[]) =>
			written({ route, live: { topics } });
		const declared = following("sites", "areas");
		expect(refused(written({ route }), declared)).toEqual(["live"]);
		expect(refused(following("sites"), declared)).toEqual(["live"]);
		expect(refused(following("areas", "sites"), declared)).toEqual([]);
		class Extending extends declared {}
		expect(refused(Extending, declared)).toEqual([]);
	});

	test("SEC-76: idempotent left out is refused", () => {
		const declared = written({ idempotent: true });
		expect(refused(written(), declared)).toEqual(["idempotent"]);
		expect(refused(written({ idempotent: true }), declared)).toEqual([]);
		expect(refused(written({ idempotent: false }), written())).toEqual([]);
	});

	test("SEC-76: every option of a use case is compared, or listed in the docs as not compared", async () => {
		const root = join(import.meta.dir, "../../..");
		const source = await Bun.file(
			join(root, "src/core/use-case/use-case.ts"),
		).text();
		const declaration = source.match(
			/export interface UseCaseSettings<[\s\S]*?> \{\n([\s\S]*?)\n\}/,
		)?.[1] as string;
		const options = new Set([
			...[...declaration.matchAll(/^\treadonly (\w+)\??:/gm)].map(
				([, option]) => option as string,
			),
			// What the declaration reads, as `steps`, which other types add.
			...[...source.matchAll(/\bsettings\.(\w+)/g)].map(
				([, option]) => option as string,
			),
		]);
		expect(options.size).toBeGreaterThan(12);
		const compared = COMPARED.map(([, option]) => option);
		expect([...compared, ...NOT_COMPARED].sort()).toEqual([...options].sort());

		const docs = await Bun.file(join(root, "docs/afora-json.md")).text();
		const line = (title: string) =>
			docs.split("\n").find((text) => text.startsWith(`- **${title}`)) ?? "";
		for (const [name] of COMPARED) {
			expect(line("What is compared:")).toContain(`\`${name}\``);
		}
		for (const option of NOT_COMPARED) {
			expect(line("What is not compared:")).toContain(`\`${option}\``);
		}
	});
});

describe("SEC-77: the options of a property in a use case written by hand", () => {
	/** Whether a class with the input `left` passes for a spec with `right`. */
	const same = (left: (ctx: Any) => Any, right: (ctx: Any) => Any) => {
		const taking = (field: (ctx: Any) => Any) =>
			written({
				blueprint: blueprintOf((ctx) => ({ site: field(ctx) }) as Any),
			});
		const keys = refused(taking(left), taking(right));
		if (keys.length > 0) expect(keys).toEqual(["input"]);
		return keys.length === 0;
	};
	const hosts = { hosts: "public" } as const;
	class Site extends Url.with(hosts) {}
	const forms: [string, (ctx: Any) => Any][] = [
		["Url.with", () => Url.with(hosts)],
		["ctx.url.with", (ctx) => ctx.url.with(hosts)],
		["ctx.url()", (ctx) => ctx.url(hosts)],
		["a declared class", () => Site],
		["two with", (ctx) => ctx.url.with(hosts).with({ description: "Site." })],
	];

	test("SEC-77: an option that no schema shows is compared", () => {
		for (const [, form] of forms) {
			for (const plain of [() => Url, (ctx: Any) => ctx.url]) {
				expect(same(plain, form)).toBe(false);
				expect(same(form, plain)).toBe(false);
			}
			const inside = (wrap: (field: Any) => Any) =>
				same(
					() => wrap(Url),
					(ctx) => wrap(form(ctx)),
				);
			expect(inside((field) => optionalOf(field))).toBe(false);
			expect(inside((field) => listOf(field))).toBe(false);
		}
		const https = { protocols: ["https:"] };
		expect(
			same(
				(ctx) => ctx.url.with(https),
				(ctx) => ctx.url.with({ ...https, ...hosts }),
			),
		).toBe(false);
	});

	test("SEC-77: the same options pass, inline or declared", () => {
		for (const [name, form] of forms) {
			for (const [other, right] of forms) {
				expect([name, other, same(form, right)]).toEqual([name, other, true]);
			}
		}
		const short = (ctx: Any) => ctx.email.with({ max: 80 });
		expect(same(short, short)).toBe(true);
		expect(same(short, (ctx) => ctx.email)).toBe(false);
		const https = (ctx: Any) => ctx.url.with({ protocols: ["https:"] });
		expect(same(https, https)).toBe(true);
	});

	test("SEC-77: a class with code of its own is only itself", () => {
		class Checked extends Url.with(hosts) {
			constructor(value: string) {
				super(value.toLowerCase());
			}
		}
		class Told extends Url.with(hosts) {
			host() {
				return new URL(String(this.value)).host;
			}
		}
		for (const Own of [Checked, Told]) {
			expect(
				same(
					() => Own,
					() => Own,
				),
			).toBe(true);
			expect(
				same(
					() => Own,
					() => Site,
				),
			).toBe(false);
		}
		expect(
			same(
				() => Site,
				() => StringProperty,
			),
		).toBe(false);
	});
});

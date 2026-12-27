import { describe, expect, test } from "bun:test";
import { blueprintOf } from "../../std/blueprint";
import { entityOf } from "../../std/entity";
import { StdRecordPlugins } from "../../std/record-plugins";
import { derivedKeysOf } from "../record/derived-keys";
import { copiedBy } from "./derivation";
import { encryptionIn } from "./encrypted";

const declaring = (plugin: string, encrypted: readonly string[]) => () =>
	entityOf(
		blueprintOf(() => ({})),
		{
			name: "Row",
			// biome-ignore lint/suspicious/noExplicitAny: a plugin by its name
			plugins: (ctx: any) => [ctx[plugin]],
			encrypted: encrypted as never,
		},
	);

describe("SEC-128: a key that a derived one of afora's own copies is not encrypted", () => {
	for (const [plugin, copy, from] of [
		["identity", "identity", ["issuer", "subject"]],
		["accountLink", "slot", ["purpose", "subject"]],
		["teamMember", "membership", ["teamId", "memberId"]],
		["teamInvitation", "invitation", ["teamId", "email"]],
	] as const) {
		test(`${from.join(" and ")} of ${plugin} are refused (SEC-128)`, () => {
			for (const key of from) {
				expect(declaring(plugin, [key])).toThrow(
					`"${copy}" holds a copy of "${key}"`,
				);
			}
		});
	}

	test("every function a standard record plugin derives by says what it copies (SEC-128)", () => {
		for (const { name, record } of StdRecordPlugins.list) {
			for (const [key, source] of derivedKeysOf(record)?.sources ?? []) {
				if (typeof source !== "function") continue;
				expect([name, key, copiedBy(source).length > 0]).toEqual([
					name,
					key,
					true,
				]);
			}
		}
	});

	test("the other keys of the plugin still are (SEC-128)", () => {
		const Link = declaring("accountLink", ["email"])();
		expect([...(encryptionIn(Link)?.keys ?? [])]).toEqual(["email"]);
	});
});

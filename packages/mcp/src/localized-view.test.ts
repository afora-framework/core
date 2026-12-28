import { describe, expect, test } from "bun:test";
import { localizedViewOf } from "./localized-view";

describe("afora_project of localized fields", () => {
	test("names them, from a spec and from a description (#677)", () => {
		expect(
			localizedViewOf({
				a: "text",
				title: { localized: "text" },
				summary: { kind: "blueprint", localized: { default: "pt" } },
			}),
		).toEqual({ localized: ["title", "summary"] });
		expect(localizedViewOf({ a: "text" })).toEqual({});
	});
});

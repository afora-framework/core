import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) =>
	readFileSync(join(import.meta.dir, "..", path), "utf8");

/** The body of each `## ` section of the scope page, by its heading. */
const sections = new Map(
	read("docs/scope.md")
		.split(/^## /m)
		.slice(1)
		.map((part) => {
			const end = part.indexOf("\n");
			return [part.slice(0, end), part.slice(end + 1)] as const;
		}),
);

test("scope.md has its sections and a reason for every outside (#706)", () => {
	expect([...sections.keys()]).toEqual([
		"What afora is",
		"The test for an addition",
		"Inside",
		"Outside, on purpose",
		"At the edge",
		"How it changes",
	]);
	const outside = sections.get("Outside, on purpose") ?? "";
	const bullets = outside.split("\n").filter((line) => line.startsWith("- "));
	expect(bullets.length).toBeGreaterThanOrEqual(8);
	// A title, then why it is out, then what to do instead.
	for (const bullet of bullets)
		expect(bullet).toMatch(/^- \*\*[^*]+\*\* .{20,}Instead: .{10,}/);
});

test("another implementation is pointed at the conformance suite, not turned away (#706)", () => {
	expect(sections.get("Outside, on purpose")).not.toMatch(/\*\*Ports?\b/);
	const page = sections.get("At the edge") ?? "";
	expect(page).toContain("](conformance.md)");
	expect(page).toContain("/issues/298");
	expect(page).toContain("/issues/375");
});

test("what is experimental is told as such (#706)", () => {
	expect(sections.get("Inside")).toContain("**Formulas** (experimental)");
	expect(sections.get("Outside, on purpose")).toContain(
		"most of these forms are experimental",
	);
});

test("README and CONTRIBUTING link the scope (#706)", () => {
	expect(read("README.md")).toContain("](docs/scope.md)");
	expect(read("CONTRIBUTING.md")).toContain("](docs/scope.md)");
});

test("the feature template asks the five questions (#706)", () => {
	const template = read(".github/ISSUE_TEMPLATE/feature_request.yml");
	const field = template.split("- type: ").find((f) => f.includes("id: scope"));
	expect(field).toContain("docs/scope.md");
	expect(field).toContain("required: true");
	const asked = field?.match(/^ +\d\. .+\?$/gm) ?? [];
	const page = sections.get("The test for an addition") ?? "";
	expect(asked).toHaveLength(5);
	expect(field).toContain("answers 1, 3 and 4");
	expect(page.match(/^\d\. \*\*.+\?\*\*/gm)).toHaveLength(5);
});

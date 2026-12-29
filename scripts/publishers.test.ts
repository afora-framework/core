import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkPublishers, packagesOf } from "./publishers";

const root = join(import.meta.dir, "..");
const TWO = ["lead", "second"];
const names = packagesOf(root);

/** A registry that answers `answer(name)`, and remembers what it was asked. */
function registry(answer: (name: string) => Response | Error) {
	const calls: { url: string; init: RequestInit | undefined }[] = [];
	return {
		calls,
		options: {
			publishers: TWO,
			packages: names,
			sleep: async () => {},
			fetch: async (url: string, init?: RequestInit) => {
				calls.push({ url, init });
				const answered = answer(url.replace("https://registry.npmjs.org/", ""));
				if (answered instanceof Error) throw answered;
				return answered;
			},
		},
	};
}

const owned = (...users: string[]) =>
	Response.json({
		maintainers: users.map((name) => ({ name, email: `${name}@example.com` })),
	});

test("the check covers the root and every public package (#701)", () => {
	expect(names).toContain("@afora/core");
	expect(names).toContain("create-afora");
	expect(names.length).toBeGreaterThan(20);
});

test("two owners pass (#701)", async () => {
	const npm = registry(() => owned("second", "lead"));
	const result = await checkPublishers("27.2.0", npm.options);
	expect(result.exitCode).toBe(0);
	expect(result.lines.join("\n")).not.toContain("::");
	expect(npm.calls).toHaveLength(names.length);
});

test("one owner warns on a prerelease and fails a stable (#701)", async () => {
	const npm = registry((name) =>
		name === "@afora/core" ? owned("lead", "somebody-else") : owned(...TWO),
	);
	const pre = await checkPublishers("27.2.0-beta.8", npm.options);
	expect(pre.exitCode).toBe(0);
	expect(pre.lines).toHaveLength(1);
	expect(pre.lines[0]).toStartWith("::warning::");
	expect(pre.lines[0]).toContain("`@afora/core` does not list second");
	const stable = await checkPublishers("27.2.0", npm.options);
	expect(stable.exitCode).toBe(1);
	expect(stable.lines.join("\n")).toContain("does not list second");
	expect(stable.lines.join("\n")).not.toContain("@example.com");
});

test("a second publisher that is not named fails a stable (#701)", async () => {
	const npm = registry(() => owned("lead"));
	const options = { ...npm.options, publishers: ["lead", "lead"] };
	const pre = await checkPublishers("27.2.0-rc.1", options);
	expect(pre.exitCode).toBe(0);
	expect(pre.lines[0]).toContain("a second npm owner is not named");
	expect((await checkPublishers("27.2.0", options)).exitCode).toBe(1);
});

test("a package that cannot be read is told as unread and fails a stable (#701)", async () => {
	const answers: [() => Response | Error, string, number][] = [
		[() => new Response("", { status: 404 }), "404", 1],
		[() => new Response("", { status: 503 }), "503", 3],
		[() => new Error("socket closed"), "socket closed", 3],
		[() => new Response("<html>"), "unreadable body", 3],
		[() => Response.json({ name: "@afora/core" }), "no maintainers", 3],
	];
	for (const [answer, reason, attempts] of answers) {
		const npm = registry((name) =>
			name === "@afora/core" ? answer() : owned(...TWO),
		);
		const stable = await checkPublishers("27.2.0", npm.options);
		const text = stable.lines.join("\n");
		expect(stable.exitCode, reason).toBe(1);
		expect(text).toContain(`Could not read \`@afora/core\`: ${reason}`);
		expect(text).toContain(
			reason === "404" ? "release-setup.sh" : "run the workflow again",
		);
		expect(text).not.toContain("does not list");
		expect(
			npm.calls.filter((call) => call.url.endsWith("/@afora/core")),
		).toHaveLength(attempts);
		const pre = await checkPublishers("27.2.0-alpha.3", npm.options);
		expect(pre.exitCode).toBe(0);
		expect(pre.lines).toHaveLength(1);
	}
});

test("a request that fails once is tried again (#701)", async () => {
	let failed = false;
	const npm = registry(() => {
		if (failed) return owned(...TWO);
		failed = true;
		return new Response("", { status: 500 });
	});
	expect((await checkPublishers("27.2.0", npm.options)).exitCode).toBe(0);
});

test("no request carries authorization (#701)", async () => {
	const npm = registry(() => owned(...TWO));
	await checkPublishers("27.2.0", npm.options);
	expect(npm.calls.length).toBeGreaterThan(0);
	// no header at all: no token, and no Accept that would drop `maintainers`
	for (const call of npm.calls) expect(call.init?.headers).toBeUndefined();
});

test("release.yml runs the publishers check (#701)", () => {
	const workflow = readFileSync(
		join(root, ".github/workflows/release.yml"),
		"utf8",
	);
	const detect = workflow.slice(
		workflow.indexOf("\n  detect:"),
		workflow.indexOf("\n  ci:"),
	);
	const step = detect.slice(detect.indexOf("bun scripts/publishers.ts") - 300);
	expect(detect.indexOf("bun scripts/publishers.ts")).toBeGreaterThan(
		detect.indexOf("release-channel.ts detect"),
	);
	expect(step).toContain("steps.channel.outputs.publish == 'true'");
	expect(step).toContain("steps.channel.outputs.version");
});

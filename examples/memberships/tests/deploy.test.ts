import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXAMPLE } from "../scripts/context.ts";
import { deploy } from "../scripts/deploy.ts";
import { addressOf, answers, composeOf, must, sh } from "../scripts/docker.ts";
import { databaseFor, secretsOfRun } from "../scripts/local.ts";
import { pageOf, upgradesOf } from "../scripts/status-page.ts";
import {
	checkCountsOf,
	refusedOf,
	specDiffOf,
} from "../scripts/upgrade-note.ts";

describe("the note of an upgrade", () => {
	test("holds names, codes and counts of what it was given, no value (#693)", () => {
		expect(
			specDiffOf(
				{ name: "a", entities: { A: { fields: { x: "text" } } }, list: [1] },
				{ name: "secret@example.com", entities: { B: {} }, list: [2] },
			),
		).toEqual([
			"removed /entities/A",
			"added /entities/B",
			"changed /list",
			"changed /name",
		]);
		expect(
			checkCountsOf(
				"warning jobs: [experimental_part] /Users/someone secret\nwarning queues: [experimental_part] more\nerror x.y: [bad_ref] value a@b.c\n/path/afora.json is valid.\n",
			),
		).toEqual({ "warning experimental_part": 2, "error bad_ref": 1 });
	});

	test("a renamed key is refused (#693)", () => {
		const change = (name: string) => ({
			entity: "Plan",
			key: "title",
			change: name,
		});
		for (const name of [
			"renamed",
			"removed",
			"added-required",
			"made-optional",
		]) {
			expect(refusedOf([change(name)])).toHaveLength(1);
		}
		expect(refusedOf([change("added-optional"), change("metadata")])).toEqual(
			[],
		);
	});
});

describe.skipIf(!process.env.MEMBERSHIPS_DOCKER)("a deploy", () => {
	const name = `afora-b8-ref-dep-${process.pid}`;
	const secrets = secretsOfRun();
	const account = {
		name: "CanaryName",
		email: "canary-email@secret.example",
		password: "Canary-Passw0rd!",
	};
	let database: Awaited<ReturnType<typeof databaseFor>>;
	let dir: string;
	let env: Record<string, string>;
	const options = () => ({ name, state: join(dir, "state"), env });
	const compose = () => ({ ...env, APP_IMAGE: `${name}:1.0.0` });
	const signIn = () =>
		fetch(`${addressOf(name, compose())}/api/login`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				email: account.email,
				password: account.password,
			}),
		});
	const running = () =>
		sh([
			"docker",
			"ps",
			"--filter",
			`label=com.docker.compose.project=${name}`,
			"--format",
			"{{.Image}}",
		]).stdout.trim();

	/** A copy of the application with one file changed. */
	async function changed(file: string, edit: (text: string) => string) {
		const into = await mkdtemp(join(dir, "copy-"));
		for (const path of [
			"Dockerfile",
			"package.json",
			"afora.json",
			"src",
			"scripts",
		]) {
			await cp(join(EXAMPLE, path), join(into, path), { recursive: true });
		}
		const path = join(into, file);
		const before = await readFile(path, "utf8");
		const after = edit(before);
		expect(after).not.toBe(before);
		await writeFile(path, after);
		return into;
	}

	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), `${name}-`));
		database = await databaseFor(name.replaceAll("-", "_"));
		env = { ...secrets, MEMBERSHIPS_DB: database.url, PORT: "0" };
		const first = await deploy({ version: "1.0.0", ...options() });
		expect(first.outcome).toBe("deployed");
		const registered = await fetch(
			`${addressOf(name, compose())}/api/register`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(account),
			},
		);
		expect(registered.status).toBe(200);
	}, 600_000);

	afterAll(async () => {
		sh([...composeOf(name), "down", "--volumes"], { env: compose() });
		const images = sh(["docker", "images", "--quiet", name]).stdout.split("\n");
		for (const image of images.filter(Boolean)) {
			sh(["docker", "rmi", "--force", image]);
		}
		await database.drop();
		await rm(dir, { recursive: true, force: true });
	}, 120_000);

	/** The container of the application and when it started. */
	const container = () =>
		sh([
			...["docker", "inspect", "-f", "{{.Id}} {{.State.StartedAt}}"],
			`${name}-app-1`,
		]).stdout.trim();

	test("a version that never gets ready leaves the old one serving (#693)", async () => {
		const before = container();
		const example = await changed(
			"src/server.ts",
			() => "setInterval(() => {}, 1000);\n",
		);
		const note = await deploy({
			version: "1.0.1",
			example,
			readyMs: 8000,
			...options(),
		});
		expect(note.outcome).toBe("failed");
		expect(running()).toBe(`${name}:1.0.0`);
		// It was never stopped.
		expect(container()).toBe(before);
		expect((await signIn()).status).toBe(200);
	}, 600_000);

	test("a destructive migration is refused (#693)", async () => {
		// Only the Plan has a price after its name.
		const example = await changed("src/domain/entities.ts", (text) =>
			text.replace(/\n\t\tname: ctx\.text,(?=\n\t\tprice)/, ""),
		);
		const note = await deploy({ version: "1.1.0", example, ...options() });
		expect(note.schema).toContain("Plan.name: removed");
		expect(note.outcome).toBe("refused");
		expect(running()).toBe(`${name}:1.0.0`);
		expect((await signIn()).status).toBe(200);
	}, 600_000);

	test("with no state and an application running, nothing is touched (#693)", async () => {
		const before = container();
		const note = await deploy({
			version: "1.1.1",
			...options(),
			state: join(dir, "lost"),
		});
		expect(note.outcome).toBe("refused");
		expect(container()).toBe(before);
		expect((await signIn()).status).toBe(200);
	}, 600_000);

	test("a first deploy refuses to leave stored data behind (#693)", async () => {
		const example = await changed("src/domain/entities.ts", (text) =>
			text.replace(/\n\t\tname: ctx\.text,(?=\n\t\tprice)/, ""),
		);
		sh([...composeOf(name), "stop", "app"], { env: compose() });
		try {
			const note = await deploy({
				version: "1.1.2",
				example,
				...options(),
				state: join(dir, "first"),
			});
			expect(note.schema.join()).toMatch(/plan.*name: removed/i);
			expect(note.outcome).toBe("refused");
			expect(running()).toBe("");
		} finally {
			// `compose start` would want the db service too, which is not used here.
			must(["docker", "start", `${name}-app-1`]);
		}
		expect(
			await answers(() => `${addressOf(name, compose())}/ready`, 120_000),
		).toBe(true);
	}, 600_000);

	test("an added optional key is migrated, swapped and noted (#693)", async () => {
		const example = await changed("src/domain/entities.ts", (text) =>
			text.replace(
				/(\n\t\tgatewayPlanId: [^\n]+)/,
				"$1\n\t\tsummary: ctx.optional.text,",
			),
		);
		const note = await deploy({ version: "1.2.0", example, ...options() });
		expect(note.schema).toContain("Plan.summary: added-optional");
		expect(note.outcome).toBe("deployed");
		expect(running()).toBe(`${name}:1.2.0`);
		expect((await signIn()).status).toBe(200);
		const upgrades = await upgradesOf(join(dir, "state/upgrades.jsonl"));
		expect(upgrades.map((each) => each.outcome)).toEqual([
			"deployed",
			"failed",
			"refused",
			"deployed",
		]);
		// The note is public: no value of a request, secret, address or path.
		const text = `${JSON.stringify(upgrades)}${pageOf({ lines: [], upgrades, now: Date.now() })}`;
		for (const value of [
			...Object.values(account),
			...Object.values(secrets),
			database.url,
			dir,
			EXAMPLE,
		]) {
			expect(text).not.toContain(value);
		}
	}, 600_000);
});

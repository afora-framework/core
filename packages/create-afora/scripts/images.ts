/**
 * Builds the image of each template and runs it: it must not run as root,
 * answer /health and /ready, answer 503 (with the name of the provider and
 * no error) when its database is away, and end with code 0 on SIGTERM. The
 * project of each image is the one a user gets, on the packages of this
 * repository (`bun run build:packages` first). Needs Docker.
 *
 *   bun scripts/images.ts [template[:bun|node]...]
 *
 * `drizzle-mysql` is the template drizzle with `--database mysql`, asked with
 * its database away: the servers are those of tests/templates.test.ts.
 *
 * It removes the containers, the network and the images it made.
 */
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { TEMPLATE_NAMES } from "../src/templates";
import { packWorkspace, projectOf, sh, tempDir } from "./project";

const PREFIX = `afora-images-${process.pid}`;
const DYNAMODB =
	"amazon/dynamodb-local:3.3.2@sha256:6ada631ec7aa5fc83446855eb17233e3dad184fec47477e8140c6c569cfe0c86";

const docker = (...args: string[]) => sh(["docker", ...args], process.cwd());
const must = (...args: string[]) => {
	const result = docker(...args);
	if (result.code !== 0)
		throw new Error(`docker ${args.join(" ")} failed:\n${result.output}`);
	return result.output.trim();
};

/** Makes the table, trying again while the database is still starting. */
async function createTable(image: string, env: readonly string[]) {
	for (let attempt = 0; ; attempt++) {
		try {
			must(
				...["run", "--rm", "--network", PREFIX],
				...env.flatMap((each) => ["-e", each]),
				image,
				...["bun", "scripts/create-table.ts"],
			);
			return;
		} catch (error) {
			if (attempt >= 30) throw error;
			await Bun.sleep(1000);
		}
	}
}

/** The project of `template`, with the packed tarballs inside its context. */
async function contextOf(
	template: string,
	tarballs: Record<string, string>,
): Promise<string> {
	const [name, database] = template.split("-") as [string, string?];
	const dir = await projectOf(
		name,
		await tempDir(template),
		tarballs,
		"app",
		database ? ["--database", database] : [],
	);
	const path = join(dir, "package.json");
	let manifest = await readFile(path, "utf8");
	for (const tarball of Object.values(tarballs)) {
		const inside = `./.packs/${basename(tarball)}`;
		await cp(tarball, join(dir, inside));
		manifest = manifest.replaceAll(`file:${tarball}`, `file:${inside}`);
	}
	await writeFile(path, manifest);
	// The lockfile names the tarballs where they were.
	await rm(join(dir, "bun.lock"), { force: true });
	// The one difference from the Dockerfile of a user: these tarballs, which
	// stand for the registry, are in the context before the install reads them.
	for (const file of ["Dockerfile", "Dockerfile.node"]) {
		const text = await readFile(join(dir, file), "utf8").catch(() => "");
		if (!text) continue;
		await writeFile(
			join(dir, file),
			text.replace(
				"COPY package.json",
				"COPY .packs ./.packs\nCOPY package.json",
			),
		);
	}
	return dir;
}

/** The status and body of `path` once the server of `port` answers. */
async function get(port: string, path: string) {
	for (let attempt = 0; ; attempt++) {
		try {
			const response = await fetch(`http://127.0.0.1:${port}${path}`);
			return { status: response.status, body: await response.text() };
		} catch (error) {
			if (attempt >= 100) throw error;
			await Bun.sleep(200);
		}
	}
}

const expect = (what: string, actual: unknown, expected: unknown) => {
	if (JSON.stringify(actual) !== JSON.stringify(expected))
		throw new Error(
			`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
		);
};

/** Runs `image` and checks what it answers; `ready` is what /ready gives. */
async function check(
	image: string,
	env: readonly string[],
	ready: { status: number; body: string },
): Promise<void> {
	const name = `${PREFIX}-app`;
	try {
		must(
			...["run", "-d", "--name", name, "--network", PREFIX],
			...["-p", "127.0.0.1::3000"],
			...env.flatMap((each) => ["-e", each]),
			image,
		);
		const port = must("port", name, "3000").split(":").at(-1) as string;
		expect("/health", await get(port, "/health"), {
			status: 200,
			body: '{"status":"ok"}',
		});
		expect("/ready", await get(port, "/ready"), ready);
		const user = must("exec", name, "id", "-u");
		if (user === "0") throw new Error("The image runs as root.");
		must("stop", "--timeout", "15", name);
		expect(
			"exit code after SIGTERM",
			must("inspect", "-f", "{{.State.ExitCode}}", name),
			"0",
		);
	} catch (error) {
		console.error(docker("logs", name).output);
		throw error;
	} finally {
		docker("rm", "-f", name);
	}
}

const ready = { status: 200, body: '{"status":"ready","failed":[]}' };
const away = {
	status: 503,
	body: '{"status":"unavailable","failed":["default"]}',
};

const wanted = process.argv.slice(2);
const chosen = (template: string, runtime: string) =>
	wanted.length === 0 ||
	wanted.includes(template) ||
	wanted.includes(`${template}:${runtime}`);

const tarballs = packWorkspace(await tempDir("packs"));
const images: string[] = [];
must("network", "create", PREFIX);
try {
	for (const template of [...TEMPLATE_NAMES, "drizzle-mysql"]) {
		const files = [
			["bun", "Dockerfile"],
			["node", "Dockerfile.node"],
		] as const;
		let dir: string | undefined;
		for (const [runtime, file] of files) {
			if (!chosen(template, runtime)) continue;
			dir ??= await contextOf(template, tarballs);
			if (!(await Bun.file(join(dir, file)).exists())) continue;
			const image = `${PREFIX}-${template}-${runtime}`;
			console.log(`building ${template} on ${runtime}`);
			images.push(image);
			must("build", "--load", "-t", image, "-f", join(dir, file), dir);
			if (template === "drizzle-mysql") {
				await check(
					image,
					[`DATABASE_URL=mysql://root:away@${PREFIX}-db:3306/app`],
					away,
				);
			} else if (template !== "dynamodb") {
				await check(image, [], ready);
			} else {
				const database = `${PREFIX}-db`;
				const env = [
					`AWS_ENDPOINT_URL_DYNAMODB=http://${database}:8000`,
					"AWS_REGION=local",
					"AWS_ACCESS_KEY_ID=local",
					"AWS_SECRET_ACCESS_KEY=local",
				];
				// No database yet: ready says so, with the name and nothing else.
				await check(image, env, away);
				// The table is made by the Bun image of the same project, so the
				// Node image is asked with a database only when that one was built.
				const maker = `${PREFIX}-${template}-bun`;
				if (images.includes(maker)) {
					must("run", "-d", "--name", database, "--network", PREFIX, DYNAMODB);
					await createTable(maker, env);
					await check(image, env, ready);
					docker("rm", "-f", "-v", database);
				}
			}
			console.log(`ok: ${template} on ${runtime}`);
		}
	}
} finally {
	docker("rm", "-f", "-v", `${PREFIX}-db`, `${PREFIX}-app`);
	for (const image of images) docker("rmi", "-f", image);
	docker("network", "rm", PREFIX);
}

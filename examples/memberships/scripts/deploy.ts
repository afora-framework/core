/**
 * Puts a version of the reference application in place of the one that runs,
 * on this Docker: build, `afora check`, migration, swap, `/ready`, and the note
 * of the upgrade. It stops at the first failure and leaves the old version
 * serving. Schema changes other than additions are refused; nothing rolls a
 * schema back.
 *
 *   bun scripts/deploy.ts <version>
 *
 * The secrets come from the environment (.env.example). `DEPLOY_NAME` names
 * the compose project and the image, `DEPLOY_STATE` where the note goes.
 */
import {
	appendFile,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { contextOf, EXAMPLE } from "./context.ts";
import { addressOf, answers, composeOf, type Env, must, sh } from "./docker.ts";
import {
	changeOf,
	checkCountsOf,
	type Outcome,
	refusedOf,
	specDiffOf,
	type UpgradeNote,
} from "./upgrade-note.ts";

/** The version that serves, as the last deploy left it. */
interface Current {
	readonly version: string;
	readonly image: string;
	readonly spec: unknown;
	readonly lock: unknown;
}

export interface DeployOptions {
	readonly version: string;
	/** The directory of the application that is built. */
	readonly example?: string;
	readonly name?: string;
	readonly state?: string;
	readonly env?: Env;
	/** How long the new version has to answer `/ready`. */
	readonly readyMs?: number;
}

export async function deploy({
	version,
	example = EXAMPLE,
	name = process.env.DEPLOY_NAME ?? "memberships",
	state = process.env.DEPLOY_STATE ?? join(EXAMPLE, ".deploy"),
	env = {},
	readyMs = 60_000,
}: DeployOptions): Promise<UpgradeNote> {
	// It ends in the public note and in the tag of the image.
	if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/.test(version)) {
		throw new Error(
			"A version has letters, digits, dots, dashes and underscores.",
		);
	}
	const started = Date.now();
	await mkdir(state, { recursive: true });
	const current: Current | undefined = await readFile(
		join(state, "current.json"),
		"utf8",
	).then(JSON.parse, () => undefined);
	const image = `${name}:${version}`;
	const spec = JSON.parse(await readFile(join(example, "afora.json"), "utf8"));
	let check: Record<string, number> = {};
	let schema: string[] = [];

	const note = async (outcome: Outcome) => {
		const written: UpgradeNote = {
			at: new Date().toISOString(),
			from: current?.version ?? null,
			to: version,
			outcome,
			spec: current ? specDiffOf(current.spec, spec) : [],
			check,
			schema,
			seconds: Math.round((Date.now() - started) / 1000),
		};
		await appendFile(
			join(state, "upgrades.jsonl"),
			`${JSON.stringify(written)}\n`,
		);
		return written;
	};

	/** The environment of compose with `running` as the image. */
	const of = (running: string, label: string): Env => ({
		...env,
		APP_IMAGE: running,
		APP_VERSION: label,
	});
	// A database of one's own is already there: compose starts none.
	const external = Boolean(env.MEMBERSHIPS_DB ?? process.env.MEMBERSHIPS_DB);
	const alone = external ? ["--no-deps"] : [];
	const inImage = (command: string, lock?: unknown) =>
		must(
			[
				...composeOf(name),
				"run",
				"--rm",
				"--no-TTY",
				...alone,
				...(lock === undefined ? [] : ["--env", "LOCK"]),
				"app",
				"bun",
				"scripts/schema.ts",
				command,
			],
			{ env: { ...of(image, version), LOCK: JSON.stringify(lock ?? null) } },
		);
	const up = async (running: string, label: string) => {
		const options = of(running, label);
		must([...composeOf(name), "up", "--detach", ...alone, "app"], {
			env: options,
		});
		return answers(() => `${addressOf(name, options)}/ready`, readyMs);
	};

	const cli = join(EXAMPLE, "../../packages/codegen/src/cli.ts");
	const checked = sh(
		[
			process.execPath,
			cli,
			"check",
			join(example, "afora.json"),
			"--stages",
			join(EXAMPLE, "catalogs.ts"),
		],
		{ cwd: EXAMPLE },
	);
	check = checkCountsOf(checked.output);
	if (checked.code !== 0) return note("failed");

	const context = await mkdtemp(join(tmpdir(), "memberships-context-"));
	let lock: unknown;
	try {
		await contextOf(context, example);
		must(["docker", "build", "--tag", image, context]);
		if (current) {
			const changes = JSON.parse(inImage("diff", current.lock));
			schema = changes.map(changeOf);
			if (refusedOf(changes).length > 0) return note("refused");
		}
		lock = JSON.parse(inImage("lock"));
		inImage("migrate", current?.lock);
	} catch (error) {
		// On the terminal of whoever deploys, never in the note.
		console.error(error);
		return note("failed");
	} finally {
		await rm(context, { recursive: true, force: true });
	}

	// One process at a time: the old one is stopped, then the new one starts.
	if (current) {
		must([...composeOf(name), "stop", "app"], {
			env: of(current.image, current.version),
		});
	}
	const ready = await up(image, version).catch((error) => {
		console.error(error);
		return false;
	});
	if (!ready) {
		console.error(
			sh([...composeOf(name), "logs", "app"], { env: of(image, version) })
				.output,
		);
		if (current) {
			if (!(await up(current.image, current.version))) {
				console.error("The old version did not come back: look at it now.");
			}
		} else {
			sh([...composeOf(name), "stop", "app"], { env: of(image, version) });
		}
		return note("failed");
	}
	await writeFile(
		join(state, "current.json"),
		JSON.stringify({ version, image, spec, lock } satisfies Current),
	);
	return note("deployed");
}

if (import.meta.main) {
	const [version] = process.argv.slice(2);
	if (version === undefined) throw new Error("bun scripts/deploy.ts <version>");
	const state = process.env.DEPLOY_STATE;
	const written = await deploy({
		version,
		...(state && { state: resolve(state) }),
	});
	console.log(JSON.stringify(written, null, "\t"));
	process.exit(written.outcome === "deployed" ? 0 : 1);
}

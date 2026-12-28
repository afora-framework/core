/**
 * `afora rag index [afora.json | <file.ts>#App]`: keeps `.afora/rag/index.json`
 * in step with the project, with `planIndex` and `applyIndex` of `@afora/rag`
 * (no indexing logic of its own). `@afora/rag` is an optional peer, loaded
 * when the command runs. The application of `<file>#App` is described in a
 * process of its own, so that each run reads the files as they are.
 */
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
	checkSpec,
	discoverCatalog,
	loadSpec,
	mergeCatalogs,
} from "@afora/codegen";
import type {
	Chunk,
	Embedder,
	IndexFiles,
	VectorStore,
} from "@afora/rag/experimental";
import type { Session } from "./ui/session";
import { safeText } from "./ui/theme";

/** What `rag index` takes besides the arguments, for a test. */
export interface RagOptions {
	/** Stops `--watch`, as Ctrl-C does. */
	readonly signal?: AbortSignal;
	/** Whether SIGINT and SIGTERM of the process stop `--watch`; `true` by default. */
	readonly handleSignals?: boolean;
	/** How long a burst of changes is gathered into one, in ms; 100 by default. */
	readonly debounceMs?: number;
}

// held in variables, so that the build of this package does not need them
const RAG: string = "@afora/rag/experimental";
const CHUNKS: string = "@afora/codegen/chunks";

type Rag = typeof import("@afora/rag/experimental");

const INDEX = join(".afora", "rag", "index.json");

const files: IndexFiles = {
	read: async (path) => {
		try {
			return await readFile(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw error;
		}
	},
	write: async (path, text) => {
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, text);
	},
	rename: (from, to) => rename(from, to),
	create: async (path, text) => {
		await mkdir(dirname(path), { recursive: true });
		try {
			await writeFile(path, text, { flag: "wx" });
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
			throw error;
		}
	},
	remove: (path) => rm(path, { force: true }),
	alive: (pid) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch (error) {
			return (error as NodeJS.ErrnoException).code === "EPERM";
		}
	},
};

/** Prints what an application describes of itself, to the file it is told. */
const DESCRIBE = `(async () => {
	const { pathToFileURL } = await import("node:url");
	const { writeFileSync } = await import("node:fs");
	const module = await import(pathToFileURL(process.env.AFORA_APP_FILE).href);
	const app = module[process.env.AFORA_APP_NAME];
	if (typeof app?.describe !== "function") {
		throw new Error("no application is exported as " + process.env.AFORA_APP_NAME);
	}
	writeFileSync(process.env.AFORA_APP_OUT, JSON.stringify(app.describe()));
	process.exit(0);
})().catch((error) => {
	process.stderr.write(String(error?.message ?? error));
	process.exit(1);
});`;

async function describeApp(
	cwd: string,
	file: string,
	name: string,
): Promise<object> {
	const dir = await mkdtemp(join(tmpdir(), "afora-rag-"));
	const out = join(dir, "describe.json");
	try {
		await new Promise<void>((done, fail) => {
			const child = spawn(process.execPath, ["-e", DESCRIBE], {
				cwd,
				env: {
					...process.env,
					AFORA_APP_FILE: resolve(cwd, file),
					AFORA_APP_NAME: name,
					AFORA_APP_OUT: out,
				},
				stdio: ["ignore", "ignore", "pipe"],
			});
			let told = "";
			child.stderr.on("data", (chunk) => {
				told = `${told}${chunk}`.slice(-2000);
			});
			child.on("error", fail);
			child.on("close", (code) =>
				code === 0
					? done()
					: fail(new Error(`Cannot read the application ${file}: ${told}`)),
			);
		});
		return JSON.parse(await readFile(out, "utf8")) as object;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** The chunks of the project: of its spec, or of the application of `<file>#App`. */
async function chunksOfProject(
	cwd: string,
	source: string,
	rag: Rag,
): Promise<Chunk[]> {
	const at = source.lastIndexOf("#");
	if (at !== -1) {
		return rag.chunksOf(
			await describeApp(cwd, source.slice(0, at), source.slice(at + 1)),
		);
	}
	const file = resolve(cwd, source);
	const discovered = await discoverCatalog(dirname(file));
	const { options } = mergeCatalogs(discovered, {});
	const loaded = await loadSpec(file, options);
	const { issues } = checkSpec(loaded.spec, loaded.extended, options);
	if (issues.length > 0) {
		// an index of a spec read in part would drop what it has of the rest
		const told = issues
			.slice(0, 5)
			.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
		throw new Error(
			`${source} does not validate (${issues.length} issue${issues.length === 1 ? "" : "s"}; see afora check):\n${told.join("\n")}`,
		);
	}
	const { chunksOfSpec } = (await import(
		CHUNKS
	)) as typeof import("@afora/codegen/chunks");
	return chunksOfSpec(loaded.spec, loaded.extended, options);
}

/** What the module of `--embedder` or `--vector-store` gives. */
async function moduleValue(
	cwd: string,
	flag: string,
	path: string,
	named: string,
	method: string,
): Promise<unknown> {
	const module = (await import(
		pathToFileURL(resolve(cwd, path)).href
	)) as Record<string, unknown>;
	let value = module.default ?? module[named];
	if (typeof value === "function") value = await value();
	if (typeof (value as Record<string, unknown>)?.[method] !== "function") {
		throw new Error(
			`--${flag} ${path} must export, by default or as \`${named}\`, an object with \`${method}\` or a function that gives one.`,
		);
	}
	return value;
}

const count = (number: number): string =>
	`${number} chunk${number === 1 ? "" : "s"}`;

const REASONS: Readonly<Record<string, string>> = {
	embedder:
		"The embedder or its dimensions changed: every chunk is embedded again.",
	forced: "--force: every chunk is embedded again.",
};

interface Settings {
	readonly source: string;
	readonly embedder?: Embedder;
	readonly store?: VectorStore;
	readonly dryRun: boolean;
	readonly force: boolean;
}

/** One run over the project, and what it tells. */
async function indexOnce(
	s: Session,
	rag: Rag,
	{ source, embedder, store, dryRun, force }: Settings,
): Promise<void> {
	const { cwd } = s.io;
	const chunks = await chunksOfProject(cwd, source, rag);
	const root = source.includes("#") ? cwd : dirname(resolve(cwd, source));
	const path = join(root, INDEX);
	const file = rag.indexFileOf(files, { path, pid: process.pid });
	const lock = dryRun ? undefined : await file.lock();
	try {
		// --force reads nothing, so that a broken index can be rebuilt
		let index = force ? undefined : await file.read();
		if (!embedder && index?.embedder) {
			throw new Error(
				`The index has vectors of the embedder "${index.embedder}": give --embedder to keep it, or --force to replace it by one without vectors.`,
			);
		}
		// a store that is not the one of the index is filled from the start
		const identity = store && (await store.identity());
		const other =
			identity !== undefined &&
			(identity.embedder !== embedder?.name ||
				identity.dimensions !== embedder.dimensions);
		if (store && (!identity || other)) index = undefined;
		const plan = await rag.planIndex({
			chunks,
			index,
			embedder,
			force,
			external: store !== undefined,
		});
		if (other && !force) plan.reason = "embedder";
		if (!dryRun) {
			await rag.applyIndex(plan, {
				embedder,
				store,
				save: async (next) => {
					await file.write(next);
					await lock?.refresh();
				},
			});
		}
		const counts = {
			embed: plan.embed.length,
			remove: plan.remove.length,
			keep: plan.keep.length,
		};
		const shown = relative(cwd, path);
		if (s.display.mode === "json") {
			s.io.out(
				`${JSON.stringify({ command: "rag index", ok: true, exitCode: 0, dryRun, ...counts, ...(plan.reason ? { reason: plan.reason } : {}), vectors: embedder !== undefined, index: shown }, null, 2)}\n`,
			);
			return;
		}
		const reason = plan.reason && REASONS[plan.reason];
		if (reason) s.io.out(`${reason}\n`);
		const done = dryRun
			? `would embed ${count(counts.embed)}, remove ${counts.remove}, keep ${counts.keep}`
			: `embedded ${count(counts.embed)}, removed ${counts.remove}, kept ${counts.keep}`;
		const lexical = `${dryRun ? "would index" : "indexed"} ${count(counts.embed + counts.keep)} without vectors (no --embedder), ${dryRun ? "remove" : "removed"} ${counts.remove}`;
		s.io.out(`${safeText(shown)}: ${embedder ? done : lexical}\n`);
	} finally {
		await lock?.release();
	}
}

/** Changes under these are of no source of the project. */
const IGNORED = /(^|[\\/])(node_modules|\.afora|\.git|dist)([\\/]|$)/;
const SOURCES = /\.(json|[cm]?[jt]sx?)$/;

/** Runs again after each burst of changes under `root`, until told to stop. */
async function watching(
	s: Session,
	root: string,
	once: () => Promise<void>,
	{ signal, handleSignals = true, debounceMs = 100 }: RagOptions,
): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running = false;
	let again = false;
	const go = async () => {
		if (running) {
			again = true;
			return;
		}
		running = true;
		do {
			again = false;
			await once();
		} while (again);
		running = false;
	};
	const watcher = watch(root, { recursive: true }, (_event, name) => {
		if (name && (IGNORED.test(name) || !SOURCES.test(name))) return;
		clearTimeout(timer);
		timer = setTimeout(go, debounceMs);
	});
	await go();
	if (s.display.mode !== "json") {
		s.io.out(`watching ${safeText(relative(s.io.cwd, root) || ".")}\n`);
	}
	await new Promise<void>((stop) => {
		if (signal?.aborted) stop();
		signal?.addEventListener("abort", () => stop(), { once: true });
		if (handleSignals) {
			process.once("SIGINT", () => stop());
			process.once("SIGTERM", () => stop());
		}
	});
	clearTimeout(timer);
	watcher.close();
}

export async function ragIndex(
	s: Session,
	forward: readonly string[],
	options: RagOptions = {},
): Promise<number> {
	const { values, positionals } = parseArgs({
		args: forward.slice(2),
		options: {
			embedder: { type: "string" },
			"vector-store": { type: "string" },
			"dry-run": { type: "boolean" },
			watch: { type: "boolean" },
			force: { type: "boolean" },
		},
		allowPositionals: true,
		strict: true,
	});
	const fail = (error: string, code = 1) => {
		if (s.display.mode === "json") {
			s.io.out(
				`${JSON.stringify({ command: "rag index", ok: false, exitCode: code, error }, null, 2)}\n`,
			);
		} else s.io.err(`${error.split("\n").map(safeText).join("\n")}\n`);
		return code;
	};
	if (values["vector-store"] && !values.embedder) {
		return fail("--vector-store keeps vectors: give --embedder too.", 2);
	}
	const message = (error: unknown) =>
		error instanceof Error ? error.message : String(error);
	let rag: Rag;
	try {
		rag = (await import(RAG)) as Rag;
	} catch (error) {
		return fail(
			`afora rag index needs @afora/rag. Install it in the project:\n  bun add @afora/rag\n  (or: npm install @afora/rag)\n${message(error)}`,
		);
	}
	const { cwd } = s.io;
	const source = positionals[0] ?? "afora.json";
	let settings: Settings;
	try {
		const load = async (
			flag: "embedder" | "vector-store",
			named: string,
			method: string,
		) => {
			const path = values[flag];
			return path === undefined
				? undefined
				: moduleValue(cwd, flag, path, named, method);
		};
		settings = {
			source,
			embedder: (await load("embedder", "embedder", "embed")) as
				| Embedder
				| undefined,
			store: (await load("vector-store", "vectorStore", "upsert")) as
				| VectorStore
				| undefined,
			dryRun: values["dry-run"] === true,
			force: values.force === true,
		};
	} catch (error) {
		return fail(message(error));
	}
	const once = async (): Promise<number> => {
		try {
			await indexOnce(s, rag, settings);
			return 0;
		} catch (error) {
			return fail(message(error));
		}
	};
	if (!values.watch) return once();
	// --force is for the first run: the next ones embed what changed
	const first = settings;
	const file = source.slice(
		0,
		source.includes("#") ? source.lastIndexOf("#") : source.length,
	);
	await watching(
		s,
		source.includes("#") ? cwd : dirname(resolve(cwd, file)),
		async () => {
			await once();
			settings = { ...first, force: false };
		},
		options,
	);
	return 0;
}

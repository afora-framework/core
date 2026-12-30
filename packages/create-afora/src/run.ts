import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	banner,
	closest,
	type Io,
	LANGUAGES,
	type Language,
	nextSteps,
	print,
	type Session,
	safeText,
	select,
	sessionOf,
	steps,
	symbols,
} from "@afora/cli/ui";
import { checkTarget, copyTemplate, Refusal } from "./copy";
import {
	type PackageManager,
	packageManagerOf,
	type Spawn,
	spawnPackageManager,
} from "./install";
import { nameProblem } from "./name";
import {
	DATABASE_NAMES,
	DEFAULT_TEMPLATE,
	TEMPLATE_NAMES,
	TEMPLATES,
	TEMPLATES_DIR,
} from "./templates";

/** The usage, printed by `--help` and after a misuse. */
export const USAGE = `Usage: create-afora <name> [--template ${TEMPLATE_NAMES.join("|")}] [--database ${DATABASE_NAMES.join("|")}] [--yes] [--install]

  bun create afora my-app --template drizzle
  npm create afora@latest my-app -- --template drizzle

Makes the directory <name> in the current one, from a template. With bun
create, give the long flags (--template, --yes, --version): bun does not pass
-t, -y and -v on.

Options:
  -t, --template <name>  ${TEMPLATE_NAMES.join(", ")}
      --database <name>  of the template drizzle: ${DATABASE_NAMES.join(", ")} (experimental: mysql, MariaDB included)
  -y, --yes              take the template ${DEFAULT_TEMPLATE} when --template is not given, and sqlite for drizzle, without asking
      --install          run the install of the package manager that ran create-afora, and nothing else
      --plain            plain text, in a terminal too
      --lang en|pt       the language of the interface
      --no-motion        the last frame of each screen, at once
  -h, --help             this text
  -v, --version          the version of create-afora

Exit codes: 0 done, 1 refused or failed (nothing is written when refused), 2 used wrongly.
`;

/** The words of the interface; plain output is always English. */
const WORDS: Record<
	Language,
	{
		readonly question: string;
		readonly databaseQuestion: string;
		readonly copy: (template: string) => string;
		readonly install: (pm: PackageManager) => string;
		readonly created: (name: string, template: string, files: number) => string;
		readonly cancelled: string;
	}
> = {
	en: {
		question: "Which template?",
		databaseQuestion: "Which database?",
		copy: (template) => `copy the template ${template}`,
		install: (pm) => `install the dependencies with ${pm}`,
		created: (name, template, files) =>
			`Created ${name} from the template ${template}: ${files} files.`,
		cancelled: "Cancelled: nothing was written.",
	},
	pt: {
		question: "Qual template?",
		databaseQuestion: "Qual banco?",
		copy: (template) => `copiar o template ${template}`,
		install: (pm) => `instalar as dependências com ${pm}`,
		created: (name, template, files) =>
			`${name} criado do template ${template}: ${files} arquivos.`,
		cancelled: "Cancelado: nada foi escrito.",
	},
};

/** What `run` takes besides the arguments, for a test. */
export interface RunOptions {
	/** Where the templates are; templates/ of the package by default. */
	readonly templatesDir?: string;
	/** What `--install` runs; the package manager, by default. */
	readonly spawn?: Spawn;
}

const version = (): string => {
	try {
		const manifest = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		) as { version?: string };
		return manifest.version ?? "unknown";
	} catch {
		return "unknown";
	}
};

/**
 * Runs create-afora with `argv` (without the node and script paths) and
 * gives its exit code: `0` when the project is written, `1` when it is
 * refused (an invalid name, a target that is not a new or empty directory,
 * a symbolic link, `--install` without a known package manager: then
 * nothing is written) or fails, `2` when it is used wrongly (a misuse
 * prints the usage to standard error).
 */
export async function run(
	argv: readonly string[],
	io: Io,
	options: RunOptions = {},
): Promise<number> {
	let parsed: ReturnType<typeof parseFlags>;
	try {
		parsed = parseFlags(argv);
	} catch (error) {
		return misuse(io, (error as Error).message);
	}
	const { values, positionals } = parsed;
	if (values.help) {
		io.out(USAGE);
		return 0;
	}
	if (values.version) {
		io.out(`create-afora ${version()}\n`);
		return 0;
	}
	if (
		values.lang !== undefined &&
		!(LANGUAGES as readonly string[]).includes(values.lang)
	)
		return misuse(io, `--lang takes ${LANGUAGES.join(" or ")}.`);
	if (positionals.length === 0)
		return misuse(io, "Give the name of the project: create-afora my-app.");
	if (positionals.length > 1)
		return misuse(
			io,
			`One name only: ${positionals.map((p) => safeText(p)).join(", ")}.`,
		);
	const given = values.template;
	if (given !== undefined && !TEMPLATE_NAMES.includes(given)) {
		const near = closest(given, TEMPLATE_NAMES);
		return misuse(
			io,
			`Unknown template "${safeText(given)}"${near ? `; did you mean "${near}"?` : "."} The templates are ${TEMPLATE_NAMES.join(", ")}.`,
		);
	}
	const database = values.database;
	if (database !== undefined && !DATABASE_NAMES.includes(database))
		return misuse(
			io,
			`Unknown database "${safeText(database)}": --database takes ${DATABASE_NAMES.join(" or ")}.`,
		);
	/** Why `--database` cannot go with the template `name`. */
	const noDatabase = (name: string) =>
		database === undefined || databasesOf(name).length > 0
			? undefined
			: `--database goes with --template drizzle, not with ${name}.`;
	const unfit = noDatabase(
		given ?? (values.yes ? DEFAULT_TEMPLATE : "drizzle"),
	);
	if (unfit !== undefined) return misuse(io, unfit);
	const s = sessionOf(io, {
		plain: values.plain,
		motion: !values["no-motion"],
		...(values.lang ? { lang: values.lang } : {}),
	});
	if (given === undefined && !values.yes && s.display.mode !== "rich")
		return misuse(
			io,
			`No terminal to ask in: give --template ${TEMPLATE_NAMES.join("|")}, or --yes for ${DEFAULT_TEMPLATE}.`,
		);

	const name = positionals[0] as string;
	const problem = nameProblem(name);
	if (problem !== undefined)
		return fail(s, `"${safeText(name)}" is not a valid name: ${problem}.`);
	const target = resolve(io.cwd, name);
	const invoker = packageManagerOf(io.env?.npm_config_user_agent);
	if (values.install && invoker === undefined)
		return fail(
			s,
			"--install runs the package manager that ran create-afora, and npm_config_user_agent names none of bun, npm, pnpm or yarn: nothing was written. Run create-afora through one of them, or install by hand.",
		);
	try {
		await checkTarget(target);
	} catch (error) {
		return refusal(s, error);
	}

	await banner(s, { version: version() });
	const words = WORDS[s.language];
	const template =
		given ??
		(values.yes
			? DEFAULT_TEMPLATE
			: await select(
					s,
					words.question,
					TEMPLATES.map((t) => ({
						value: t.name,
						label: t.name,
						hint: t.hint[s.language],
					})),
				));
	if (template === undefined) {
		print(s, [words.cancelled], "err");
		return 1;
	}
	const chosenUnfit = noDatabase(template);
	if (chosenUnfit !== undefined) return misuse(io, chosenUnfit);
	const databases = databasesOf(template);
	// Asked only where there is a choice and a terminal to ask in.
	const chosenDatabase =
		database ??
		(values.yes || s.display.mode !== "rich" || databases.length === 0
			? databases[0]?.name
			: await select(
					s,
					words.databaseQuestion,
					databases.map((each) => ({
						value: each.name,
						label: each.name,
						hint: each.hint[s.language],
					})),
				));
	if (databases.length > 0 && chosenDatabase === undefined) {
		print(s, [words.cancelled], "err");
		return 1;
	}
	const overlaid =
		chosenDatabase !== undefined && chosenDatabase !== databases[0]?.name;

	// The target is checked again: the select may have waited a while.
	let exists: boolean;
	try {
		exists = await checkTarget(target);
	} catch (error) {
		return refusal(s, error);
	}
	let written: string[] = [];
	let installFailure: string | undefined;
	try {
		await steps(s, [
			{
				label: words.copy(template),
				run: async () => {
					written = await copyTemplate(
						join(options.templatesDir ?? TEMPLATES_DIR, template),
						target,
						{
							name,
							exists,
							...(overlaid
								? {
										overlay: join(
											options.templatesDir ?? TEMPLATES_DIR,
											`${template}-${chosenDatabase}`,
										),
									}
								: {}),
						},
					);
				},
			},
			...(values.install && invoker
				? [
						{
							label: words.install(invoker),
							run: async () => {
								const quiet = s.display.mode !== "plain";
								const result = await (options.spawn ?? spawnPackageManager)(
									invoker,
									["install"],
									{ cwd: target, quiet },
								);
								if (result.code !== 0)
									installFailure = `${invoker} install exited with ${result.code}${quiet && result.output ? `:\n${result.output.trimEnd()}` : "."}`;
							},
						},
					]
				: []),
		]);
	} catch (error) {
		return refusal(s, error, target);
	}

	const pm = invoker ?? "bun";
	const chosen = TEMPLATES.find((t) => t.name === template);
	const commands = [
		`cd ${name}`,
		...(values.install && !installFailure ? [] : [`${pm} install`]),
		...(chosen?.before?.(pm) ?? []),
		...(databases.find((each) => each.name === chosenDatabase)?.before?.(pm) ??
			[]),
		`${pm} run test`,
		`${pm} run start`,
	];
	if (s.display.mode === "plain" || s.display.mode === "json") {
		print(s, [
			`Created ${name} from the template ${template}: ${written.length} files in ${target}.`,
			"Next steps:",
			...commands.map((command) => `  ${command}`),
		]);
	} else {
		print(s, [
			"",
			`  ${symbols(s.paint).ok} ${words.created(name, template, written.length)}`,
			"",
		]);
		nextSteps(s, commands);
	}
	if (installFailure !== undefined) return fail(s, installFailure);
	return 0;
}

function parseFlags(argv: readonly string[]) {
	return parseArgs({
		args: [...argv],
		allowPositionals: true,
		strict: true,
		options: {
			template: { type: "string", short: "t" },
			database: { type: "string" },
			yes: { type: "boolean", short: "y", default: false },
			install: { type: "boolean", default: false },
			plain: { type: "boolean", default: false },
			lang: { type: "string" },
			"no-motion": { type: "boolean", default: false },
			help: { type: "boolean", short: "h", default: false },
			version: { type: "boolean", short: "v", default: false },
		},
	});
}

/** The databases the template `name` may be made for. */
const databasesOf = (name: string) =>
	TEMPLATES.find((each) => each.name === name)?.databases ?? [];

/** A misuse: the message and the usage on standard error, exit `2`. */
function misuse(io: Io, message: string): number {
	io.err(`create-afora: ${message}\n\n${USAGE}`);
	return 2;
}

/** A failure or a refusal: the message on standard error, exit `1`. */
function fail(s: Session, message: string): number {
	const plain = s.display.mode === "plain" || s.display.mode === "json";
	print(
		s,
		[
			plain
				? `create-afora: ${message}`
				: `${symbols(s.errPaint).bad} create-afora: ${message}`,
		],
		"err",
	);
	return 1;
}

function refusal(s: Session, error: unknown, target?: string): number {
	if (error instanceof Refusal) return fail(s, error.message);
	const code = (error as NodeJS.ErrnoException).code;
	if (
		target !== undefined &&
		(code === "EEXIST" ||
			code === "ENOTEMPTY" ||
			code === "ENOTDIR" ||
			code === "EISDIR")
	)
		return fail(
			s,
			`${target} changed while the template was copied (it is no longer a new or empty directory): create-afora wrote nothing there and removed its copy.`,
		);
	return fail(s, (error as Error).message);
}

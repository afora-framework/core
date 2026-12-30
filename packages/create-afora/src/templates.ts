import { fileURLToPath } from "node:url";
import type { PackageManager } from "./install";

/** A template: a directory of templates/, copied as it is. */
export interface Template {
	readonly name: string;
	/** What it stores with, shown beside its name in the select. */
	readonly hint: { readonly en: string; readonly pt: string };
	/** The commands to run after `cd` and the install, before the tests. */
	readonly before?: (pm: PackageManager) => readonly string[];
	/**
	 * The databases it may be made for, the first its own: any other is the
	 * directory `templates/<name>-<database>`, copied over it.
	 */
	readonly databases?: readonly Database[];
}

/** A database of a template that has a choice. */
interface Database {
	readonly name: string;
	readonly hint: { readonly en: string; readonly pt: string };
	/** The commands to run after `cd` and the install, before the tests. */
	readonly before?: (pm: PackageManager) => readonly string[];
}

/** The templates, in the order of the select; the first is the default of `--yes`. */
export const TEMPLATES: readonly Template[] = [
	{
		name: "memory",
		hint: {
			en: "repositories in memory, an HTTP API on Hono",
			pt: "repositórios em memória, uma API HTTP no Hono",
		},
	},
	{
		name: "drizzle",
		hint: {
			en: "SQLite through @afora/drizzle, with migrations by drizzle-kit",
			pt: "SQLite com @afora/drizzle, migrações pelo drizzle-kit",
		},
		databases: [
			{
				name: "sqlite",
				hint: {
					en: "a file, nothing else runs",
					pt: "um arquivo, nada mais precisa rodar",
				},
			},
			{
				name: "mysql",
				hint: {
					en: "MySQL or MariaDB (experimental)",
					pt: "MySQL ou MariaDB (experimental)",
				},
				before: (pm) => [
					"docker run -d -p 127.0.0.1:3306:3306 -e MYSQL_ROOT_PASSWORD=afora -e MYSQL_DATABASE=app mysql:8.4",
					'echo "DATABASE_URL=mysql://root:afora@127.0.0.1:3306/app" > .env',
					`${pm} run db:migrate`,
				],
			},
		],
	},
	{
		name: "dynamodb",
		hint: {
			en: "one DynamoDB table, DynamoDB Local in development",
			pt: "uma tabela DynamoDB, DynamoDB Local no desenvolvimento",
		},
		before: (pm) => [
			"docker run -d -p 127.0.0.1:8000:8000 amazon/dynamodb-local",
			`${pm} run db:create`,
		],
	},
];

/** The names of the databases `--database` takes. */
export const DATABASE_NAMES: readonly string[] = TEMPLATES.flatMap(
	(t) => t.databases?.map((database) => database.name) ?? [],
);

/** The template `--yes` takes. */
export const DEFAULT_TEMPLATE = "memory";

/** The names of the templates. */
export const TEMPLATE_NAMES: readonly string[] = TEMPLATES.map((t) => t.name);

/** The directory of the templates: templates/ beside src/ and dist/. */
export const TEMPLATES_DIR = fileURLToPath(
	new URL("../templates/", import.meta.url),
);

/** Files stored under another name, since npm leaves a .gitignore out of a package (and a dotfile is easy to drop). */
export const RENAMED: Readonly<Record<string, string>> = {
	_gitignore: ".gitignore",
	"_yarnrc.yml": ".yarnrc.yml",
	_dockerignore: ".dockerignore",
};

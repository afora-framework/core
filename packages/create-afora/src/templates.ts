import { fileURLToPath } from "node:url";
import type { PackageManager } from "./install";

/** A template: a directory of templates/, copied as it is. */
export interface Template {
	readonly name: string;
	/** What it stores with, shown beside its name in the select. */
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
	},
	{
		name: "dynamodb",
		hint: {
			en: "one DynamoDB table, DynamoDB Local in development",
			pt: "uma tabela DynamoDB, DynamoDB Local no desenvolvimento",
		},
		before: (pm) => [
			"docker run -d -p 8000:8000 amazon/dynamodb-local",
			`${pm} run db:create`,
		],
	},
];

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

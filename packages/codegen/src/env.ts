/**
 * The environment variables a spec declares: the fields of its environments
 * and each `{ "env": "NAME" }` it reads a credential from. Names only, never
 * a value, neither of the process nor a default of the spec.
 */
import { ENCRYPTION_KEYS, encryptedKeysOf } from "./encrypted";
import type { ResolvedSpec, Spec } from "./spec/types";

/** A variable an application declares. */
export interface EnvironmentVariable {
	readonly name: string;
	/** Whether the application does not start, or a call fails, without it. */
	readonly required: boolean;
	/** The declarations that read it, as paths in the spec. */
	readonly from: readonly string[];
}

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a field of an environment may be left unset. */
function mayBeUnset(field: unknown): boolean {
	if (typeof field === "string") return field.endsWith("?");
	if (!isObject(field)) return false;
	return (
		field.optional === true ||
		field.default !== undefined ||
		(isObject(field.with) && field.with.default !== undefined)
	);
}

/** The parts of a spec that may read a variable by `{ "env": "NAME" }`. */
const READERS = [
	"provider",
	"providers",
	"remotes",
	"services",
	"useCases",
	"outputs",
];

/** A use case written here keeps the values of its steps out: they are data. */
const DATA = new Set(["implementation", "input", "response"]);

/** The variables `spec`, with the specs it extends, declares, by name. */
export function environmentVariablesOf(
	spec: Spec,
	extended: Readonly<Record<string, ResolvedSpec>> = {},
): EnvironmentVariable[] {
	const found = new Map<string, { required: boolean; from: Set<string> }>();
	const add = (name: string, required: boolean, from: string) => {
		const held = found.get(name) ?? { required: false, from: new Set() };
		held.required ||= required;
		held.from.add(from);
		found.set(name, held);
	};
	const walk = (value: unknown, path: string) => {
		if (Array.isArray(value)) {
			for (const [index, item] of value.entries()) {
				walk(item, `${path}.${index}`);
			}
			return;
		}
		if (!isObject(value)) return;
		const { env } = value;
		if (
			typeof env === "string" &&
			Object.keys(value).every((key) => key === "env" || key === "prefix")
		) {
			add(env, true, path);
			return;
		}
		for (const [key, item] of Object.entries(value)) {
			if (!DATA.has(key)) walk(item, `${path}.${key}`);
		}
	};
	const chain = (of: Readonly<Record<string, ResolvedSpec>>): Spec[] =>
		Object.values(of).flatMap((resolved) => [
			resolved.spec,
			...chain(resolved.extends ?? {}),
		]);
	// One extended along two paths is one set of declarations.
	const specs = [...new Set([spec, ...chain(extended)])] as unknown as Obj[];
	for (const each of specs) {
		const environments = isObject(each.environments) ? each.environments : {};
		for (const [name, environment] of Object.entries(environments)) {
			if (!isObject(environment) || !isObject(environment.fields)) continue;
			for (const [key, field] of Object.entries(environment.fields)) {
				// `"NAME?"` marks an optional field in the key as well.
				add(
					key.replace(/\?$/, ""),
					!key.endsWith("?") && !mayBeUnset(field),
					`environments.${name}`,
				);
			}
		}
		for (const [name, entity] of Object.entries(
			isObject(each.entities) ? each.entities : {},
		)) {
			if (isObject(entity) && encryptedKeysOf(entity).length > 0)
				add(ENCRYPTION_KEYS, true, `entities.${name}`);
			// The option of a formula that is a variable of the environment.
			if (isObject(entity)) walk(entity.formulas, `entities.${name}.formulas`);
		}
		for (const key of READERS) walk(each[key], key);
	}
	return [...found]
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.map(([name, { required, from }]) => ({
			name,
			required,
			from: [...from].sort(),
		}));
}

/** The formats of `afora env`. */
export const ENV_FORMATS = ["list", "dotenv", "json"] as const;

/** `variables` as `format` prints them. */
export function environmentText(
	variables: readonly EnvironmentVariable[],
	format: (typeof ENV_FORMATS)[number],
): string {
	if (format === "json") return JSON.stringify(variables, null, "\t");
	const kind = (variable: EnvironmentVariable) =>
		variable.required ? "required" : "optional";
	if (format === "dotenv") {
		return variables
			.map(
				(variable) =>
					`# ${kind(variable)}: ${variable.from.join(", ")}\n${variable.name}=\n`,
			)
			.join("");
	}
	if (variables.length === 0)
		return "The spec declares no environment variable.";
	const width = Math.max(...variables.map(({ name }) => name.length));
	return variables
		.map(
			(variable) =>
				`${variable.name.padEnd(width)}  ${kind(variable)}  ${variable.from.join(", ")}`,
		)
		.join("\n");
}

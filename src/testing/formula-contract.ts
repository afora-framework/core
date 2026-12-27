import type { AnyEntityClass } from "../core/entity/event";
import { Exception } from "../core/exception/exception";
import {
	eventNamesOf,
	formulaPlanOf,
	formulasOf,
} from "../core/formula/entity";
import {
	FormulaConflict,
	FormulaRequirementMissing,
} from "../core/formula/exceptions";
import {
	FORMULA_OPERATIONS,
	formulaOf,
	internalsOf,
} from "../core/formula/formula";
import { checkRepositoryRequirements } from "../core/formula/requirements";
import type {
	AnyFormula,
	FormulaEntity,
	FormulaEntry,
	FormulaPlan,
	IFormulaUse,
} from "../core/formula/types/formula.interface";
import type { FormulaCatalogEntry } from "../core/formula/types/package.interface";
import { recordNameOf } from "../core/record/name";
import { inMemoryProvider } from "../core/repository/in-memory";
import type { RepositoryState } from "../core/repository/state";
import type { AnyRepository } from "../core/repository/types/repository.interface";
import { upcastRows } from "../core/repository/upcast";
import type { AnyUseCasePlugin } from "../core/use-case/types/plugin.interface";
import type { AnyUseCaseClass } from "../core/use-case/use-case";
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
	StdUseCases,
} from "../index";
import { formulaVersionProblemOf } from "../std/formulas/changes";
import { formulaEntriesOf } from "../std/formulas/entries";
import type { ContractRunner } from "./provider-contract";

/** An entity a formula of the catalog under test is applied to. @experimental */
export interface FormulaContractCase {
	/**
	 * Declares an entity that has what the formula requires, with `formulas`:
	 * `(formulas) => entityOf(Fields, { name: "Post", formulas })`.
	 */
	readonly entity: (formulas: readonly FormulaEntry[]) => FormulaEntity;
	/** The options of the formula; needed when it requires some. */
	readonly options?: Readonly<Record<string, unknown>>;
	/**
	 * Declares a repository of `entity` that has what the formula requires. By
	 * default, one in memory with the actions its use cases need, which keeps
	 * what it deletes when the formula asks for it; a formula that requires
	 * `tenant` needs one with a `scope`.
	 */
	readonly repository?: (entity: FormulaEntity) => AnyRepository;
	/**
	 * The access of the use cases the formula gives without one, when they ask
	 * for more than a scope: `{ scopes, tenant }`, for one of a tenant.
	 */
	readonly access?: Readonly<Record<string, unknown>>;
	/**
	 * Rows of the entity as earlier versions of the formula stored them, each of
	 * which must still be read; `id` and `createdAt` may be left out.
	 */
	readonly rows?: readonly Readonly<Record<string, unknown>>[];
}

/** What {@link formulaContract} takes besides the runner and the catalog. @experimental */
export interface FormulaContractOptions {
	/** The `formulas` of the `"afora"` field of the `package.json` of the package. */
	readonly entries: unknown;
	/**
	 * What `entries` was in the last version of the package that was published:
	 * keep a copy of it at each release. A formula that changed since must say so
	 * by its version, a breaking change by a major one.
	 */
	readonly previous?: unknown;
	/** An entity for each formula of the catalog, by the name of the formula. */
	readonly cases: Readonly<Record<string, FormulaContractCase>>;
}

const PATH = "/contract";
/** The operations of `resourceOf` when it lists none. */
const ACTIONS = ["create", "list", "get", "update", "delete"];
const SCOPES = { scopes: ["contract"] };

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

/** Where `a` and `b`, two JSON values, first differ, keys in any order; `undefined` when they do not. */
function differenceOf(a: unknown, b: unknown, at = ""): string | undefined {
	if (a === b) return undefined;
	if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) {
		return at;
	}
	for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
		const inner = differenceOf(
			a[key],
			b[key],
			at === "" ? key : `${at}.${key}`,
		);
		if (inner !== undefined) return inner;
	}
	return undefined;
}

const show = (value: unknown): string => JSON.stringify(value) ?? "nothing";

/** What is at `path` of `value`. */
const at = (value: unknown, path: string): unknown =>
	path === ""
		? value
		: path
				.split(".")
				.reduce<unknown>(
					(held, key) => (isObject(held) ? held[key] : undefined),
					value,
				);

const describeError = (error: unknown): string =>
	error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/** Whether `error`, or what caused it, is one of `Class`. */
const isOf = (error: unknown, Class: Parameters<Exception["is"]>[0]) =>
	error instanceof Exception && error.is(Class);

function thrownBy(run: () => unknown): unknown {
	try {
		run();
	} catch (error) {
		return error;
	}
	return undefined;
}

/** The parts of `plan` that are data. */
const dataOf = (plan: FormulaPlan | undefined): unknown =>
	JSON.parse(
		JSON.stringify(
			(plan?.parts ?? []).map(({ kind, name, value }) => ({
				kind,
				name,
				value:
					kind === "useCase" && typeof value.plugin !== "string"
						? { ...value, plugin: value.plugin.name }
						: value,
			})),
		),
	);

/**
 * The contract test of the formulas a package exports in a catalog of
 * `formulaCatalogOf`: what makes each work in TypeScript and in an
 * `afora.json` alike, as cases of `runner`. What its use cases do on real
 * input stays the tests of its author.
 *
 * - `entries`, the `formulas` of the `"afora"` field of the `package.json`,
 *   say what the code says, so that codegen and the MCP server, which read
 *   them and never run the package, tell the truth;
 * - with `previous`, those of the last version, a formula that changed has a
 *   higher version, a major one for what may break an application (a minor one
 *   below 1.0.0), and the rows stored under the last one are still read;
 * - each formula applies to the entity of its case, and an entity without
 *   what it requires is refused, with `FormulaRequirementMissing`;
 * - beside another formula that gives the same it is refused, with
 *   `FormulaConflict`;
 * - `resourceOf` serves its use cases: each plugin of the package gives the
 *   class the name, the route and the access it is called with;
 * - none of its use cases has the name of a standard operation, which the same
 *   resource may serve;
 * - the events of the entity of its case are those its data names;
 * - its options go through JSON and give the same parts.
 *
 * @experimental
 *
 * @example
 * ```ts
 * import { describe, expect, it } from "bun:test";
 * import { blueprintOf, entityOf } from "@afora/core";
 * import { formulaCatalogOf, formulaOf } from "@afora/core/experimental";
 * import { formulaContract } from "@afora/core/testing";
 *
 * const Formulas = formulaCatalogOf(
 * 	formulaOf("dated", { indexes: { byDate: { where: ["createdAt"] } } }),
 * );
 * // In a package: import manifest from "../package.json", then manifest.afora.formulas.
 * const entries = [
 * 	{
 * 		name: "dated",
 * 		export: "Formulas",
 * 		version: "1.0.0",
 * 		gives: { indexes: { byDate: { where: ["createdAt"] } } },
 * 	},
 * ];
 *
 * formulaContract({ describe, it, expect }, Formulas, {
 * 	entries,
 * 	cases: {
 * 		dated: {
 * 			entity: (formulas) =>
 * 				entityOf(blueprintOf((ctx) => ({ title: ctx.text })), {
 * 					name: "Post",
 * 					formulas,
 * 				}),
 * 		},
 * 	},
 * });
 * ```
 */
export function formulaContract(
	runner: ContractRunner,
	catalog: { readonly list: readonly AnyFormula[]; readonly context: object },
	{ entries, previous, cases }: FormulaContractOptions,
): void {
	const { describe, it } = runner;
	if (!Array.isArray(catalog?.list) || catalog.list.length === 0) {
		throw new TypeError(
			"formulaContract: expected a catalog of formulaCatalogOf with one formula at least.",
		);
	}
	if (!isObject(cases)) {
		throw new TypeError(
			"formulaContract: expected options.cases to have an entity for each formula of the catalog.",
		);
	}

	describe("formula contract: the package", () => {
		it("package.json says what the code says", () => {
			const listed = (Array.isArray(entries) ? entries : []).filter(isObject);
			const [first] = listed;
			const fix =
				'write in "formulas" of its "afora" field what formulaEntriesOf(catalog, { export }) of @afora/core/experimental gives';
			if (typeof first?.export !== "string") {
				throw new Error(
					`The package.json lists no formula with the "export" of its catalog: ${fix}.`,
				);
			}
			const expected = formulaEntriesOf(catalog, {
				export: first.export,
				...(typeof first.module === "string" ? { module: first.module } : {}),
			});
			for (const entry of expected) {
				const told = listed.find(({ name }) => name === entry.name);
				const where = differenceOf(told, entry);
				if (where === undefined) continue;
				throw new Error(
					told === undefined
						? `The package.json does not list the formula "${entry.name}": ${fix}.`
						: `The package.json says ${show(at(told, where))} in "${where}" of the formula "${entry.name}", and the code ${show(at(entry, where))}: ${fix}.`,
				);
			}
			const stray = listed.find(
				({ name }) => !expected.some((entry) => entry.name === name),
			);
			if (stray !== undefined || listed.length !== expected.length) {
				throw new Error(
					`The package.json lists ${stray === undefined ? "a formula twice" : `the formula ${show(stray.name)}, which the catalog does not have`}: ${fix}.`,
				);
			}
		});

		if (previous === undefined) return;
		it("the version of each formula tells what changed since the last one", () => {
			if (!Array.isArray(previous)) {
				throw new Error(
					'"previous" must be the "formulas" of the "afora" field of the last version of the package.',
				);
			}
			const now = formulaEntriesOf(catalog, { export: "Formulas" });
			for (const { module: _, ...before } of previous.filter(isObject)) {
				// Where it is imported from is told by the package, not by the code.
				const found = now.find(({ name }) => name === before.name);
				const after = found && { ...found, export: String(before.export) };
				if (after === undefined) {
					throw new Error(
						`Formula "${String(before.name)}": it is gone, and an application that lists it stops. Take it out of "previous" too once a major version of the package says so.`,
					);
				}
				const problem = formulaVersionProblemOf(
					before as unknown as FormulaCatalogEntry,
					after,
				);
				if (problem !== undefined) {
					throw new Error(`Formula "${after.name}": ${problem}.`);
				}
			}
		});
	});

	for (const formula of catalog.list) {
		formulaCases(runner, catalog, formula, cases[formula.name]);
	}
}

function formulaCases(
	{ describe, it }: ContractRunner,
	catalog: { readonly list: readonly AnyFormula[]; readonly context: object },
	formula: AnyFormula,
	given: FormulaContractCase | undefined,
): void {
	const { name, requires = {} } = formula;
	const fail = (message: string): never => {
		throw new Error(`Formula "${name}": ${message}`);
	};
	const useOf = (options: unknown): FormulaEntry =>
		Object.keys(formula.options).length === 0
			? formula
			: ((
					catalog.context as Readonly<
						Record<string, (options: unknown) => IFormulaUse>
					>
				)[name]?.(options) ?? fail("the context of the catalog lacks it."));
	const use = () => useOf(given?.options ?? {});
	const caseOf = (): FormulaContractCase =>
		given ??
		fail(`give it a case, an entity to apply it to, in cases.${name}.`);
	const entityOfCase = (formulas = [use()]): FormulaEntity => {
		const { entity } = caseOf();
		try {
			return entity(formulas);
		} catch (error) {
			return fail(
				`the entity of its case is refused (${describeError(error)}): it must have what the formula requires.`,
			);
		}
	};
	const { useCases = {} } = internalsOf(formula).parts;
	const pluginOf = (plugin: AnyUseCasePlugin | string) =>
		typeof plugin === "string"
			? (StdUseCases.plugins as Readonly<Record<string, AnyUseCasePlugin>>)[
					plugin
				]
			: plugin;
	const repositoryOfCase = (entity: FormulaEntity): AnyRepository =>
		given?.repository?.(entity) ??
		(repositoryOf({
			entity: entity as never,
			provider: inMemoryProvider(),
			deletion: requires.deletion ?? "hard",
			actions: [
				...new Set([
					"findById",
					...Object.values(useCases).flatMap(
						({ plugin }) => pluginOf(plugin)?.requires.actions ?? [],
					),
				]),
			],
		} as never) as unknown as AnyRepository);

	describe(`formula contract (${name})`, () => {
		it("applies to an entity that has what it requires", () => {
			const applied = formulasOf(entityOfCase());
			const own = applied.find((each) => each.name === name);
			if (
				// One that requires the plugin of another formula is beside it.
				(applied.length !== 1 && requires.plugins === undefined) ||
				own?.version !== formula.version
			) {
				fail(
					"the entity of its case must be declared with the formulas it is given, and no other.",
				);
			}
		});

		it("refuses an entity without what it requires", () => {
			const { keys, plugins, unique, tenant, deletion } = requires;
			if ((keys ?? plugins ?? unique) !== undefined) {
				const error = thrownBy(() =>
					entityOf(
						blueprintOf((ctx) => ({ contractOnly: ctx.text })),
						{
							name: "Bare",
							formulas: [use()],
						},
					),
				);
				if (!isOf(error, FormulaRequirementMissing)) {
					fail(
						`an entity with one text is not refused for what it requires (${describeError(error)}).`,
					);
				}
			}
			if ((tenant ?? deletion) !== undefined) {
				const entity = entityOfCase();
				const error = thrownBy(() =>
					checkRepositoryRequirements(
						"Contract",
						recordNameOf(entity as AnyEntityClass),
						formulaPlanOf(entity),
						{ tenant: false, deletion: "hard" },
					),
				);
				if (!isOf(error, FormulaRequirementMissing)) {
					fail(
						`a repository with neither scope nor deletion is not refused (${describeError(error)}).`,
					);
				}
			}
		});

		it("is refused beside another formula that gives the same", () => {
			const { indexes } = internalsOf(formula).parts;
			const [plugin] = formula.plugins;
			const takesOptions = Object.keys(formula.options).length > 0;
			const same =
				plugin !== undefined
					? { plugins: [plugin] }
					: // What an option gives is not the same without it.
						takesOptions
						? undefined
						: Object.keys(useCases).length > 0
							? { useCases }
							: indexes && { indexes: { ...indexes } };
			if (same === undefined) return;
			const other = formulaOf("contractOther", same);
			const { entity } = caseOf();
			const error = thrownBy(() => entity([use(), other]));
			if (!isOf(error, FormulaConflict)) {
				fail(
					`it applies beside a formula that gives the same (${describeError(error)}), where FormulaConflict is expected.`,
				);
			}
		});

		it("resourceOf serves its use cases with the name, the route and the access it gives", () => {
			const names = Object.keys(useCases);
			if (names.length === 0) return;
			const entity = entityOfCase();
			const repository = repositoryOfCase(entity);
			const plan = formulaPlanOf(entity);
			const silent = names.filter(
				(each) => useCases[each]?.access === undefined,
			);
			const serve = (
				transaction: boolean,
			): Readonly<Record<string, AnyUseCaseClass>> =>
				commandOf({
					transaction,
					name: "Contract",
					useCases: resourceOf(repository, {
						path: PATH,
						actions: [],
						...(silent.length === 0
							? {}
							: {
									access: Object.fromEntries(
										silent.map((each) => [each, given?.access ?? SCOPES]),
									),
								}),
					} as never),
				} as never).useCases as never;
			let served: ReturnType<typeof serve>;
			try {
				served = serve(false);
			} catch {
				// A use case that holds a row is only served in a transaction.
				try {
					served = serve(true);
				} catch (error) {
					return fail(
						`resourceOf does not serve it (${describeError(error)}); give its case the repository it needs.`,
					);
				}
			}
			const nameWith = (operation: string): string =>
				`${operation.charAt(0).toUpperCase()}${operation.slice(1)}${recordNameOf(entity as AnyEntityClass)}`;
			for (const part of plan?.parts ?? []) {
				if (part.kind !== "useCase") continue;
				const {
					plugin,
					route,
					access = given?.access ?? SCOPES,
					options = {},
				} = part.value;
				const UseCase = served[part.name];
				if (UseCase === undefined) {
					return fail(`resourceOf does not give "${part.name}".`);
				}
				const maker = pluginOf(plugin) as AnyUseCasePlugin;
				// Made as a standard operation, it has the name of the part.
				const base = (FORMULA_OPERATIONS as readonly string[]).includes(
					maker.name,
				)
					? part.name
					: maker.name;
				const expected = options.name ?? nameWith(base);
				const wrong = (what: string, has: unknown, asked: unknown) =>
					fail(
						`the plugin "${maker.name}" makes "${part.name}" with the ${what} ${show(has)}, where ${show(asked)} is expected: its compile must hand on the options name, route, access, description, tags and deprecated.`,
					);
				if (UseCase.useCaseName !== expected) {
					wrong("name", UseCase.useCaseName, expected);
				}
				const standard = Object.keys(StdUseCases.plugins).find(
					(operation) =>
						ACTIONS.includes(operation) &&
						nameWith(operation) === UseCase.useCaseName,
				);
				if (standard !== undefined) {
					fail(
						`"${part.name}" makes the use case "${UseCase.useCaseName}", the name "${standard}" of the same resource has: leave the option "name" out, or give another.`,
					);
				}
				const path = route && `${PATH}${route.path ?? ""}`;
				if (UseCase.route?.path !== path) {
					wrong("path", UseCase.route?.path, path);
				}
				if (differenceOf(UseCase.access, access) !== undefined) {
					wrong("access", UseCase.access, access);
				}
				const renamed = maker.make(repository, {
					...options,
					...(given?.access === undefined ? {} : { access }),
					name: "ContractRenamed",
				});
				if (renamed.useCaseName !== "ContractRenamed") {
					wrong("name", renamed.useCaseName, "ContractRenamed");
				}
			}
		});

		it("reads the rows that earlier versions stored", () => {
			const { rows = [] } = caseOf();
			if (rows.length === 0) return;
			const entity = entityOfCase();
			const state = { name, entity } as unknown as RepositoryState;
			const read = (row: Readonly<Record<string, unknown>>) => {
				try {
					return upcastRows(state, [row])[0] as Record<string, unknown>;
				} catch (error) {
					return fail(
						`its upgrade refuses the row ${show(row)} (${describeError(error)}).`,
					);
				}
			};
			for (const given of rows) {
				const row = {
					id: "01890a5d-ac96-774b-bcce-b302099a8057",
					createdAt: "2026-01-01T00:00:00.000Z",
					...given,
				};
				const brought = read(row);
				const { issues } = (
					entity as unknown as {
						safeParse(value: unknown): {
							readonly issues?: readonly { code: string; path: unknown[] }[];
						};
					}
				).safeParse(brought);
				if (issues !== undefined) {
					fail(
						`the row ${show(given)} is not read (${issues.map(({ code, path }) => `${path.join(".")}: ${code}`).join(", ")}): give a renamed key "renamedFrom", a new one "fill", name one that is gone in "drops", or give the formula an "upgrade".`,
					);
				}
				if (differenceOf(read(brought), brought) !== undefined) {
					fail(
						`its upgrade changes a row that is in shape already, ${show(brought)}: it is called for every row that is read.`,
					);
				}
			}
		});

		it("raises the events its data names", () => {
			const { events } = internalsOf(formula).parts;
			if (events === undefined) return;
			const entity = entityOfCase();
			const entry = formulaEntriesOf(catalog, { export: "Formulas" }).find(
				(each) => each.name === name,
			);
			const made = eventNamesOf(events, entity);
			if (differenceOf(entry?.gives?.events, made) !== undefined) {
				fail(
					`it gives the entity of its case the events ${show(made)}, and its data says ${show(entry?.gives?.events)}: the names of its events cannot depend on the entity.`,
				);
			}
		});

		it("its options go through JSON and give the same", () => {
			const entity = entityOfCase();
			const descriptor = formulasOf(entity).find((each) => each.name === name);
			const options = descriptor?.options ?? {};
			const back = JSON.parse(JSON.stringify(options));
			if (differenceOf(back, options) !== undefined) {
				fail(
					`its options are not JSON: ${show(options)} comes back otherwise, so an afora.json cannot hold them.`,
				);
			}
			const again = caseOf().entity([useOf(back)]);
			const where = differenceOf(
				dataOf(formulaPlanOf(entity)),
				dataOf(formulaPlanOf(again)),
			);
			if (where !== undefined) {
				fail(`the same options, from JSON, give another "${where}".`);
			}
		});
	});
}

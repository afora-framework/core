/**
 * The keys of a query that read one language of a localized field, as
 * `"title.pt"`. Only for a localized field and a language it was declared
 * with: any other dotted key is a key like any other.
 */
import { localizedInfoOf } from "../blueprint/localized-info";
import { isBlueprint } from "../blueprint/is-blueprint";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import type { LocalizedInfo } from "../blueprint/types/localized.interface";
import {
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
} from "./exceptions";
import type { ProviderQuery, RepositoryIndex } from "./types/query.interface";
import type {
	AnyRepositoryEntity,
	IRepositoryProvider,
} from "./types/repository.interface";

/** A key split in the localized field and the language it reads. */
export interface LocalizedPath {
	readonly base: string;
	readonly language: string;
}

/** The fields of `entity`: none for one a test makes by hand without a blueprint. */
const fieldsOf = (entity: AnyRepositoryEntity) =>
	((entity as { blueprint?: { properties?: object } }).blueprint?.properties ??
		{}) as Readonly<Record<string, BlueprintField | undefined>>;

/** The localized field `key` names a language of, declared or not. */
function localizedOfPath(
	entity: AnyRepositoryEntity,
	key: string,
):
	| (LocalizedPath & { field: AnyBlueprint; info: LocalizedInfo })
	| undefined {
	const at = key.indexOf(".");
	if (at < 0) return undefined;
	const fields = fieldsOf(entity);
	const base = key.slice(0, at);
	// A key of that whole name is a key of its own.
	if (Object.hasOwn(fields, key) || !Object.hasOwn(fields, base)) {
		return undefined;
	}
	const field = fields[base];
	if (!isBlueprint(field)) return undefined;
	const info = localizedInfoOf(field);
	return info && { base, language: key.slice(at + 1), field, info };
}

const declares = (info: LocalizedInfo, language: string): boolean =>
	language === info.default || info.others.includes(language);

/** The field and language `key` reads, when the language was declared. */
export function localizedPathOf(
	entity: AnyRepositoryEntity,
	key: string,
): LocalizedPath | undefined {
	const path = localizedOfPath(entity, key);
	return path && declares(path.info, path.language)
		? { base: path.base, language: path.language }
		: undefined;
}

/** Why `key` is refused when it reads a language its localized field does not declare. */
export function languageRefusal(
	entity: AnyRepositoryEntity,
	key: string,
): string | undefined {
	const path = localizedOfPath(entity, key);
	if (path === undefined || declares(path.info, path.language)) {
		return undefined;
	}
	const { default: main, others } = path.info;
	return `"${path.language}" is not a language of "${path.base}": ${[main, ...others].join(", ")}.`;
}

/** The key of the entity `key` reads: itself, or the localized field of a path. */
export const baseKeyOf = (entity: AnyRepositoryEntity, key: string): string =>
	localizedPathOf(entity, key)?.base ?? key;

/** The field of the values of `key`: of a key, or of one language of a localized one. */
export function fieldAt(
	entity: AnyRepositoryEntity,
	key: string,
): BlueprintField | undefined {
	const fields = fieldsOf(entity);
	if (Object.hasOwn(fields, key)) return fields[key];
	const path = localizedOfPath(entity, key);
	return path && declares(path.info, path.language)
		? path.field.properties[path.language]
		: undefined;
}

/** The keys of a query that read one language of a localized field. */
const pathsIn = (
	entity: AnyRepositoryEntity,
	keys: readonly (string | undefined)[],
): string | undefined =>
	keys.find(
		(key): key is string =>
			key !== undefined && localizedPathOf(entity, key) !== undefined,
	);

const reads = (provider: IRepositoryProvider): boolean =>
	provider.capabilities?.localized === true;

/**
 * Throws `InvalidRepositoryQuery`, before the provider is called, when a query
 * reads one language of a localized field and the provider does not
 * (`capabilities.localized`).
 */
export function assertLocalizedQuery(
	source: string,
	entity: AnyRepositoryEntity,
	provider: IRepositoryProvider,
	{ where = {}, orderBy = [] }: Pick<ProviderQuery, "where" | "orderBy">,
): void {
	if (reads(provider)) return;
	const { or } = where as { readonly or?: unknown };
	const path = pathsIn(entity, [
		...[where, ...(Array.isArray(or) ? or : [])].flatMap((conditions) =>
			Object.keys(conditions as object),
		),
		...orderBy.map(({ key }) => key),
	]);
	if (path === undefined) return;
	throw new InvalidRepositoryQuery({
		source,
		details: {
			reason: `The provider does not query one language of a localized field, as "${path}" (capabilities.localized).`,
		},
	});
}

/**
 * Throws `InvalidRepositoryDeclaration` when an index of the repository `name`
 * names one language of a localized field and the provider does not query one.
 */
export function assertLocalizedIndexes(
	name: string,
	entity: AnyRepositoryEntity,
	indexes: Readonly<Record<string, RepositoryIndex>>,
	provider: IRepositoryProvider,
): void {
	if (reads(provider)) return;
	for (const [index, { where, orderBy }] of Object.entries(indexes)) {
		const path = pathsIn(entity, [...where, orderBy]);
		if (path === undefined) continue;
		throw new InvalidRepositoryDeclaration({
			source: name,
			details: {
				reason: `The index "${index}" names "${path}", and the provider does not query one language of a localized field (capabilities.localized).`,
			},
		});
	}
}

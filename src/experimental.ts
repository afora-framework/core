/**
 * `@afora/core/experimental`: features that may change in any release. Not
 * covered by the compatibility policy in `VERSIONING.md`. See
 * `docs/api-tiers.md`.
 */

// JSON Web Tokens moved to the stable `@afora/core/adapters` (#186). These are
// the same objects, kept here for one release so imports keep working.
export {
	/** @deprecated Import from `@afora/core/adapters`. */
	InvalidJwtOptions,
	/** @deprecated Import from `@afora/core/adapters`. */
	jwtOf,
} from "./core/auth/jwt";
export type {
	/** @deprecated Import from `@afora/core/adapters`. */
	DescribedJwtOptions,
	/** @deprecated Import from `@afora/core/adapters`. */
	Jwt,
	/** @deprecated Import from `@afora/core/adapters`. */
	JwtAlgorithm,
	/** @deprecated Import from `@afora/core/adapters`. */
	JwtOptions,
	/** @deprecated Import from `@afora/core/adapters`. */
	JwtSubject,
	/** @deprecated Import from `@afora/core/adapters`. */
	JwtTokenOptions,
} from "./core/auth/types/jwt.interface";
export { sliceOf, sliceValue } from "./core/blueprint/slice";
export type {
	SlicedBlueprint,
	SlicedValue,
	SliceMask,
	ValueMask,
} from "./core/blueprint/types/slice.interface";
export {
	eventPolicyCatalogOf,
	eventPolicyDescriptionOf,
} from "./core/event-policy/event-policy";
export { stageDescriptionOf } from "./core/output/stage";
export {
	type PropertyLineage,
	propertyLineageOf,
} from "./core/property/lineage";
export { providerDescriptionOf } from "./core/repository/provider";
// The query rules of providers moved to the stable `@afora/core/adapters`
// (#262). These are the same objects, kept here for one release.
export {
	/** @deprecated Import from `@afora/core/adapters`. */
	matchesQuery,
	/** @deprecated Import from `@afora/core/adapters`. */
	prepareQuery,
	/** @deprecated Import from `@afora/core/adapters`. */
	sameValue,
	/** @deprecated Import from `@afora/core/adapters`. */
	selectRows,
} from "./core/repository/query";
export { useCaseOriginOf } from "./core/use-case/plugin";
export { useCaseTargetOf } from "./core/use-case/target";
export type { UseCaseOriginInfo } from "./core/use-case/types/plugin.interface";
export type { StdTokenOptions } from "./std/use-cases/types";

// Moved out of stable before the 27.0 freeze (#59): types unused by the
// examples, the packages and the docs, and covered by a stable export. See
// "Moved before 27.0" in `docs/api-tiers.md` for what would promote each one.

// What `entityOf` keeps under `EntitySettings`, with bookkeeping that may
// still change; `app.describe()` is the stable read of `versioned` and `expires`.
export type { EntityStorageSettings } from "./core/entity/types/entity.interface";
// Property type plumbing: the first names the internal base class, the second
// is `Record<string, AnyPropertyConstructor>`.
export type { AbstractPropertyConstructor } from "./core/property/types/abstract-property-constructor.type";
export type { IPropertyCollection } from "./core/property/types/property-collection.type";
// The interface holding each generated repository method: name the repository
// with `RepositoryOf<typeof Entity, [...]>` instead. The values these methods
// take and give (`RepositoryPage`, `RepositoryCursorQuery`...) stay stable.
export type {
	RepositoryExists,
	RepositoryExplain,
	RepositoryFindCursor,
	RepositoryFindMany,
	RepositoryFindPage,
	RepositoryForEachPage,
} from "./core/repository/types/query.interface";
export type {
	RepositoryCount,
	RepositoryCreate,
	RepositoryDelete,
	RepositoryIncrement,
	RepositoryRestore,
	RepositoryUpdate,
} from "./core/repository/types/repository.interface";

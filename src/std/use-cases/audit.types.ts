import type {
	BlueprintField,
	IBlueprintCollection,
	IBlueprintList,
} from "../../core/blueprint/types/blueprint.interface";
import type { OptionalProperty } from "../../core/property/types/optional-property.type";
import type {
	AnyRepository,
	AnyRepositoryEntity,
} from "../../core/repository/types/repository.interface";
import type { AccessDeclaration } from "../../core/use-case/types/access.interface";
import type {
	EntityOfRepository,
	UseCaseTarget,
} from "../../core/use-case/types/plugin.interface";
import type { StepsUseCaseConstructor } from "../../core/use-case/use-case";
import type { Integer, StringProperty } from "../properties/primitives";
import type { DateTime } from "../properties/time";
import type { StdNoHookOptions, StdUseCaseOptions } from "./types";

/** The options of `auditLog`. @experimental */
interface StdAuditLogOptions
	extends Omit<StdUseCaseOptions, "access" | "idempotent" | "live" | "errors">,
		StdNoHookOptions {
	/** Who may read the log, and so every value in it: required, and never public. */
	readonly access: AccessDeclaration;
	/** The largest `limit` the input takes. Defaults to 100. */
	readonly maxLimit?: number;
}

/** The options of `auditOf`. @experimental */
interface StdAuditOfOptions extends StdAuditLogOptions {
	/** The entity whose history it gives, by the id of one. */
	readonly entity: AnyRepositoryEntity;
}

interface PageOfEntries<Repository extends AnyRepository>
	extends IBlueprintCollection {
	readonly items: IBlueprintList<
		EntityOfRepository<Repository> & BlueprintField
	>;
	readonly limit: typeof Integer;
	readonly next: OptionalProperty<typeof StringProperty>;
}

interface PageInput extends IBlueprintCollection {
	readonly limit: OptionalProperty<typeof Integer>;
	readonly after: OptionalProperty<typeof StringProperty>;
}

interface HistoryInput extends PageInput {
	readonly id: typeof StringProperty;
}

interface LogInput extends PageInput {
	readonly principal: OptionalProperty<typeof StringProperty>;
	readonly entity: OptionalProperty<typeof StringProperty>;
	readonly operation: OptionalProperty<typeof StringProperty>;
	readonly action: OptionalProperty<typeof StringProperty>;
	readonly "createdAt.gt": OptionalProperty<typeof DateTime>;
	readonly "createdAt.gte": OptionalProperty<typeof DateTime>;
	readonly "createdAt.lt": OptionalProperty<typeof DateTime>;
	readonly "createdAt.lte": OptionalProperty<typeof DateTime>;
}

/** `auditOf`: the entries of one entity, by its id, the last first. Experimental. */
export type AuditOfMaker = <Repository extends AnyRepository>(
	repository: Repository & UseCaseTarget<Repository, "findCursor">,
	options: StdAuditOfOptions,
) => StepsUseCaseConstructor<
	HistoryInput,
	PageOfEntries<Repository>,
	{ readonly repository: Repository }
>;

/** `auditLog`: the entries of every entity, the last first, by who, what and when. Experimental. */
export type AuditLogMaker = <Repository extends AnyRepository>(
	repository: Repository & UseCaseTarget<Repository, "findCursor">,
	options: StdAuditLogOptions,
) => StepsUseCaseConstructor<
	LogInput,
	PageOfEntries<Repository>,
	{ readonly repository: Repository }
>;

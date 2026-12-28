/**
 * What the core reads of the flags without loading the code that evaluates
 * them: an application with no flags carries none of it. It hangs from each
 * flag instead (see `flagOf`).
 */
import type { ILogger } from "../logger/logger";
import type { Principal } from "../use-case/types/access.interface";
import type { AnyFlag, FlagProvider } from "./types/flags.interface";

/** Who a flag is evaluated for. */
export interface FlagCaller {
	readonly principal?: Principal | null;
	readonly tenant?: unknown;
}

/**
 * A value read for a call; `failed` when the provider did, or its rules cannot
 * be read, and it is the default.
 */
export interface FlagRead {
	readonly value: unknown;
	readonly failed?: true;
}

/** The flags of one call: each is read and evaluated once. */
export interface FlagsHeld {
	read(flag: AnyFlag, logger: ILogger | undefined): Promise<FlagRead>;
}

/** The code that evaluates flags, which each flag carries. */
export interface FlagEngine {
	hold(provider: FlagProvider | undefined, caller: FlagCaller): FlagsHeld;
}

/** The key of the engine of a flag. */
export const FlagEngineKey: unique symbol = Symbol("afora.flag.engine");

/** The flags of an application, on the use case classes it binds. */
export interface ApplicationFlags {
	readonly flags: Readonly<Record<string, AnyFlag>>;
	readonly provider: FlagProvider | undefined;
	/** The application that declares each flag, for `describe()`. */
	readonly from: Readonly<Record<string, string>>;
}

export const ApplicationFlagsKey: unique symbol = Symbol(
	"afora.application.flags",
);

/** What may carry the flags of an application. */
export type FlagsHolder = {
	readonly [ApplicationFlagsKey]?: ApplicationFlags;
};

/** The engine `flag` carries; `undefined` for what `flagOf` did not make. */
export const engineOf = (flag: unknown): FlagEngine | undefined =>
	(flag as { readonly [FlagEngineKey]?: FlagEngine } | undefined)?.[
		FlagEngineKey
	];

/**
 * The key of what a provider over a repository carries, so that the
 * application that registers the repository reads it bound, as it does the
 * others: `over` gives the provider the application uses.
 */
export const FlagRepositoryKey: unique symbol = Symbol("afora.flag.repository");

export interface FlagRepositoryBinding {
	readonly repository: object;
	/** A provider of its own over `bound`: the given one is left as it was. */
	over(bound: object): FlagProvider;
}

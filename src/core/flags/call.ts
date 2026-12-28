import { errorMessageOf } from "../exception/exception";
import { type ILogger, writeLog } from "../logger/logger";
import { isTenantValue } from "../use-case/access";
import { evaluateFlag } from "./evaluate";
import type { FlagCaller, FlagEngine, FlagRead, FlagsHeld } from "./key";
import type { AnyFlag, FlagProvider } from "./types/flags.interface";

/** The rules that no longer pass their flag, already told of. */
const told = new Set<string>();

function warnStale(
	flag: string,
	rules: unknown,
	logger: ILogger | undefined,
): void {
	// The rules are the version: changed rules that still fail are told again.
	const version = `${flag} ${JSON.stringify(rules)}`;
	if (told.has(version)) return;
	if (told.size >= 1000) told.clear();
	told.add(version);
	writeLog(logger, "warn", "flag-rules-refused", { flag });
}

/**
 * The flags of one call, for one caller: each is read from `provider` and
 * evaluated once, so every use case of the call sees the same value.
 */
function hold(
	provider: FlagProvider | undefined,
	{ principal, tenant }: FlagCaller,
): FlagsHeld {
	const read = new Map<string, Promise<FlagRead>>();
	const named = isTenantValue(tenant) ? (tenant as string | number) : undefined;
	const evaluate = async (
		flag: AnyFlag,
		logger: ILogger | undefined,
	): Promise<FlagRead> => {
		let rules: unknown;
		try {
			rules = await provider?.rulesOf(
				flag.name,
				named === undefined ? {} : { tenant: named },
			);
			const { value, stale } = evaluateFlag(flag, rules, {
				principal: principal ?? null,
				...(named === undefined ? {} : { tenant: named }),
			});
			if (!stale) return { value };
			warnStale(flag.name, rules, logger);
			// Rules that are there and cannot be read: as a provider that failed.
			return { value, failed: true };
		} catch (error) {
			writeLog(logger, "warn", "flag-provider-failed", {
				flag: flag.name,
				exception: { message: errorMessageOf(error) },
			});
			return { value: flag.default, failed: true };
		}
	};
	return {
		read(flag, logger) {
			let value = read.get(flag.name);
			if (value === undefined) {
				value = evaluate(flag, logger);
				read.set(flag.name, value);
			}
			return value;
		},
	};
}

export const flagEngine: FlagEngine = Object.freeze({ hold });

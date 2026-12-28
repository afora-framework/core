/** What a client is told of the flags: the visible ones, evaluated for who asks. */
import { ApplicationFlagsKey, engineOf, type FlagsHolder } from "../flags/key";
import type { AnyFlag } from "../flags/types/flags.interface";
import { resolveLogger } from "../logger/logger";
import {
	ApplicationRuntimeKey,
	type RuntimeHolder,
	withApplicationRuntime,
} from "../runtime-scope";
import type { CheckedTenant } from "../use-case/scope";
import type { Principal } from "../use-case/types/access.interface";
import { accessGuardOf } from "./access";
import type { OperationDescriptor } from "./types/output.interface";

/** Key of the use case class of an operation, on its descriptor. */
export const OperationUseCaseKey: unique symbol = Symbol(
	"afora.operation.useCase",
);

/** The visible flags of one application, and a use case of it to read them as. */
interface VisibleFlags {
	readonly UseCase: object;
	readonly flags: readonly AnyFlag[];
}

/** The visible flags of the applications that serve `operations`, each name once. */
export function visibleFlagsOf(
	operations: readonly OperationDescriptor[],
): readonly VisibleFlags[] {
	const seen = new Set<object>();
	const names = new Set<string>();
	const visible: VisibleFlags[] = [];
	for (const operation of operations) {
		const UseCase = (operation as { readonly [OperationUseCaseKey]?: object })[
			OperationUseCaseKey
		];
		const application = (UseCase as FlagsHolder | undefined)?.[
			ApplicationFlagsKey
		];
		if (!UseCase || !application || seen.has(application)) continue;
		seen.add(application);
		const flags = Object.values(application.flags).filter(
			(flag) => flag.visible && !names.has(flag.name),
		);
		for (const { name } of flags) names.add(name);
		if (flags.length > 0) visible.push({ UseCase, flags });
	}
	return visible;
}

/**
 * The tenant of a caller of no operation: only what the claims of the caller
 * say, when every operation with a tenant fills it from the same one. A
 * tenant the request names is not taken: nothing here asks whether the caller
 * is in it.
 */
export function flagTenantOf(
	operations: readonly OperationDescriptor[],
): ((principal: Principal) => CheckedTenant) | undefined {
	let found: OperationDescriptor | undefined;
	let from: string | undefined;
	for (const operation of operations) {
		const { access } = operation;
		if (!access || access.public === true || !access.tenant) continue;
		const key = access.tenant.context;
		const path = access.context?.[key];
		if (path === undefined) return undefined;
		if (from !== undefined && from !== `${key} ${path}`) return undefined;
		from = `${key} ${path}`;
		found = operation;
	}
	if (!found?.access) return undefined;
	const { tenantOf } = accessGuardOf(
		found.id,
		found.access,
		found.context,
		undefined,
		found.input,
	);
	return tenantOf && ((principal) => tenantOf(principal, {}));
}

/** The values of `visible` for a caller: a provider that fails gives the default. */
export async function flagValuesFor(
	visible: readonly VisibleFlags[],
	principal: Principal | null,
	tenant: unknown,
): Promise<Record<string, unknown>> {
	const values: Record<string, unknown> = {};
	for (const { UseCase, flags } of visible) {
		const application = (UseCase as FlagsHolder)[ApplicationFlagsKey];
		const held = engineOf(flags[0])?.hold(application?.provider, {
			principal,
			tenant,
		});
		if (!held) continue;
		const read = () =>
			Promise.all(
				flags.map(async (flag) => {
					const logger = resolveLogger(undefined, UseCase as never);
					values[flag.name] = (await held.read(flag, logger)).value;
				}),
			);
		const runtime = (UseCase as RuntimeHolder)[ApplicationRuntimeKey];
		await (runtime === undefined
			? read()
			: withApplicationRuntime(runtime, read));
	}
	return values;
}

import type { IRepositoryProvider } from "./types/repository.interface";

/** The operations of a provider that others take the place of. */
export type Operations = Partial<Record<keyof IRepositoryProvider, unknown>>;

/**
 * `provider` with `operations` in the place of its own. Its other members are
 * its own, read live: what a provider made on start can do is known only then.
 */
export function overlaid(
	provider: IRepositoryProvider,
	operations: Operations,
): IRepositoryProvider {
	const inner = provider as unknown as Record<PropertyKey, unknown>;
	const bound = new Map<PropertyKey, unknown>();
	return new Proxy(
		{},
		{
			get(_target, member) {
				if (Object.hasOwn(operations, member)) {
					return operations[member as keyof Operations];
				}
				const value = inner[member];
				if (typeof value !== "function" || member === "constructor") {
					return value;
				}
				if (!bound.has(member)) bound.set(member, value.bind(provider));
				return bound.get(member);
			},
			has: (_target, member) => member in provider,
			getPrototypeOf: () => provider,
			set: () => false,
			defineProperty: () => false,
		},
	) as unknown as IRepositoryProvider;
}

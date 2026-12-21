import { repositoryOf } from "../core/repository/repository";
import type { IRepositoryProvider } from "../core/repository/types/repository.interface";
import { blueprintOf } from "./blueprint";
import { entityOf } from "./entity";
import { Key } from "./properties/identity";

/**
 * A key a caller sent with an `idempotent` operation, and the answer it got.
 * Its `id` is a digest of the operation, who called, the tenant and the key,
 * and `fingerprint` one of the input: neither is stored as it was sent.
 */
export class IdempotencyKey extends entityOf(
	blueprintOf((ctx) => ({
		/** The operation id, e.g. `"Orders.place"`. */
		operation: ctx.string,
		fingerprint: ctx.string,
		/** `running`: the call that holds it has not ended. `done`: answered. */
		status: ctx.enumOf(["running", "done"]),
		/** The call that holds it, or held it. */
		claimedBy: ctx.string,
		/** Another call may take it from then on, while it is `running`. */
		leaseUntil: ctx.dateTime,
		/** The key is free from then on. */
		keptUntil: ctx.dateTime,
		/** The status the use case chose with `withStatus`, if it did. */
		httpStatus: ctx.optionalOf(ctx.integer),
		/** The JSON text that was sent, with what is sensitive masked. */
		answer: ctx.optionalOf(ctx.string),
	})),
	{
		name: "IdempotencyKey",
		id: Key,
		versioned: true,
		expires: { at: "keptUntil" },
		change: [
			"fingerprint",
			"status",
			"claimedBy",
			"leaseUntil",
			"keptUntil",
			"httpStatus",
			"answer",
		],
	},
) {}

/**
 * The repository of the keys of an application, which registers it and names
 * it in `idempotency`:
 * `applicationOf({ entities: { IdempotencyKey }, repositories: { IdempotencyKeys }, idempotency: { repository: IdempotencyKeys } })`.
 * Without `provider`, it reads and writes through the one of the application.
 */
export function idempotencyKeysOf(
	settings: { readonly provider?: IRepositoryProvider } = {},
) {
	return repositoryOf({
		entity: IdempotencyKey,
		actions: [
			"findById",
			"findMany",
			"count",
			"explain",
			"create",
			"update",
			"delete",
		],
		// A read other than by id fails instead of walking every key.
		scans: "reject",
		deletion: "hard",
		...(settings.provider === undefined ? {} : { provider: settings.provider }),
	});
}

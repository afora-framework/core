import { eventOf } from "@afora/core";
import {
	type FormulaEntity,
	formulaCatalogOf,
	formulaOf,
	InvalidFormulaOption,
} from "@afora/core/experimental";
import {
	DELETED,
	discardImage,
	makeImageVariants,
	READY,
	REPLACED,
	removeImage,
	STORED,
	setImage,
} from "./use-cases";

/** Runs a use case of the formula when the entity raises `event`. */
const onEvent = (event: string, run: string, key: string) => ({
	on: event,
	run,
	input: { id: "$event.id", image: `$event.${key}` },
	tenant: true as const,
});

/** For the owner, who is the caller, as `ownable` guards what changes a row. */
const owned = {
	options: { owner: { context: "userId" } },
	access: { context: { userId: "subject" } },
} as const;

const GUARD = "it is what keeps the field written by the formula alone";

/**
 * The image of a key of the entity, an optional field of `imageOf` that is in
 * `change`: `setImage` takes the upload and `removeImage` takes it away, and a
 * job rewrites the original without its metadata and makes the variants. The
 * application gives the services `storage` and `imageProcessor`, and
 * `delivery`. No `create` or `update` takes the key. Experimental.
 */
export const illustrated = formulaOf("illustrated", {
	description:
		"An image of the entity kept in a storage, set by a use case of its own, with variants made by a job. Experimental.",
	options: { image: { type: "key", kinds: ["other"] } },
	keeps: { create: GUARD, update: GUARD, register: GUARD },
	// setImage and removeImage check the owner; the jobs take a delivery alone
	carriesOwner: true,
	give: (model, options) => {
		const key = options.image;
		const refuse = (reason: string): never => {
			throw new InvalidFormulaOption({
				source: model.name,
				details: { formula: "illustrated", option: "image", reason },
			});
		};
		if (!model.keys[key]?.optional) {
			refuse(
				`the key "${key}" must be optional, as an entity is made before its image is sent`,
			);
		}
		if (!model.keys[key]?.change) {
			refuse(
				`the key "${key}" must be in "change" of the entity, which the formula writes through`,
			);
		}
		const omit = { omit: [key] };
		/** What every use case takes of the formula. */
		const image = { image: key };
		const guard = model.has("ownable") ? owned : undefined;
		return {
			operations: { create: omit, update: omit, register: omit },
			events: (entity: FormulaEntity) => ({
				emits: [
					eventOf(STORED, entity),
					eventOf(READY, entity),
					eventOf(REPLACED, entity),
				],
				onDelete: eventOf(DELETED, entity),
			}),
			useCases: {
				setImage: {
					plugin: setImage,
					options: { ...image, ...guard?.options },
					route: { method: "post", path: "/{id}/image" },
					...(guard && { access: guard.access }),
				},
				removeImage: {
					plugin: removeImage,
					options: { ...image, ...guard?.options },
					route: { method: "delete", path: "/{id}/image" },
					...(guard && { access: guard.access }),
				},
				makeImageVariants: {
					plugin: makeImageVariants,
					options: image,
					access: { public: true },
				},
				discardImage: {
					plugin: discardImage,
					options: image,
					access: { public: true },
				},
			},
			subscriptions: {
				makeOnStored: onEvent(STORED, "makeImageVariants", key),
				discardOnReady: onEvent(READY, "discardImage", key),
				discardOnReplaced: onEvent(REPLACED, "discardImage", key),
				discardOnDeleted: onEvent(DELETED, "discardImage", key),
			},
		} as const;
	},
});

/** The formulas of `@afora/storage/images`. */
export const ImageFormulas = formulaCatalogOf(illustrated);

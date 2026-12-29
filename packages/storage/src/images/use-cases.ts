/** The use cases of the formula `illustrated`. */
import {
	blueprintOf,
	type EventDefinition,
	eventOf,
	type ILogger,
	Logger,
	RepositoryConcurrencyConflict,
	serviceOf,
	type UseCaseCompilation,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { CurrentDelivery } from "@afora/core/experimental";
import { StorageObjectNotFound } from "../exceptions";
import { essenceOf, MEDIA_EXTENSIONS } from "../key";
import type { StorageService } from "../types";
import { InvalidImage } from "./exceptions";
import {
	declarationOf,
	type ImageDeclaration,
	type ImageFormat,
	type ImageValue,
	type StoredVariant,
} from "./field";
import { imageInfoOf } from "./info";
import {
	directoryOf,
	imageKeyOf,
	randomPart,
	rowPathOf,
	uploadKeyOf,
} from "./keys";
import type { ImageProcessor } from "./processor";

/** The events of an illustrated entity, which its subscriptions listen to. */
export const STORED = "illustratedStored";
export const READY = "illustratedReady";
export const REPLACED = "illustratedReplaced";
export const DELETED = "illustratedDeleted";

/** The attempts of a delivery: after the last, nothing runs the job again. */
const ATTEMPTS = 10;
/** The reads of `swap` before it gives up on a row that keeps changing. */
const SWAPS = 3;

/** The formats an upload is rewritten in: the port writes no GIF. */
const FORMATS: Readonly<Record<string, ImageFormat>> = {
	"image/png": "png",
	"image/jpeg": "jpeg",
	"image/webp": "webp",
	"image/avif": "avif",
};

const Storages = serviceOf<StorageService>("storage");
const Processors = serviceOf<ImageProcessor>("imageProcessor");

type Target = Parameters<Parameters<typeof useCasePluginOf>[1]["compile"]>[0];
type Options = Readonly<Record<string, unknown>>;

/** An entity as the steps and their functions hold it. */
interface Row {
	readonly id: string | number;
	readonly isDeleted: boolean;
	toJSON(): Readonly<Record<string, unknown>>;
}

/** The repository, as these use cases read and write it. */
interface Rows {
	findById(id: unknown): Promise<Row | undefined>;
	findMany(query: object): Promise<readonly Row[]>;
	patch(
		target: unknown,
		set: object,
		options: { readonly where: object },
	): Promise<Row | undefined>;
}

/** What a function of a step gets after its arguments. */
interface Run {
	readonly dependencies: {
		readonly repository: Rows;
		readonly storage: StorageService;
		readonly processor: ImageProcessor;
		/** Of the job alone. */
		readonly logger: ILogger;
	};
}

/** Queues an event of the entity on `row`: `emit` is for its own methods. */
const raise = (row: Row, event: EventDefinition): void =>
	(row as unknown as { emit(event: EventDefinition): void }).emit(event);

/** What the use cases of one repository share. */
function settingsOf(target: Target, options: Options) {
	const key = options.image as string;
	const declaration = declarationOf(target.field(key).field);
	if (declaration === undefined) {
		return target.unavailable(
			`the key "${key}" is not an image field: declare it with imageOf or ctx.image`,
		);
	}
	const entity = target.entityName;
	const soft = target.deletion === "soft";
	if (soft && !target.actions.includes("findMany")) {
		target.unavailable(
			'with soft deletion, the repository needs the action "findMany", to tell a deleted row from a removed one',
		);
	}
	const imageIn = (row: Row | undefined) =>
		row?.toJSON()[key] as ImageValue | undefined;
	return {
		key,
		target: target.entity,
		declaration,
		entity,
		/** The key of the entity in a response, as in the standard use cases. */
		as: "item",
		imageIn,
		directoryIn: (value: ImageValue | undefined, id: unknown) =>
			directoryOf(value?.key, entity, id),
		/** The row of `id`, a soft deleted one included. */
		read: async (rows: Rows, id: unknown) =>
			soft
				? (await rows.findMany({ where: { id }, withDeleted: true }))[0]
				: rows.findById(id),
	};
}

type Settings = ReturnType<typeof settingsOf>;

/** The route, the access, the name and the like, as given to the use case. */
function metaOf(
	settings: Settings,
	{ image: _image, owner: _owner, name, ...rest }: Options,
	verb: string,
) {
	return {
		...rest,
		name: (name as string | undefined) ?? `${verb}${settings.entity}`,
	};
}

/** Every key an image of `directory` may have written. */
function keysOf(
	directory: string,
	declaration: ImageDeclaration,
	value?: ImageValue,
): string[] {
	const images = imageKeyOf(directory, "");
	const listed = Object.values(value?.variants ?? {}).map(({ key }) => key);
	return [
		...new Set([
			uploadKeyOf(directory),
			...Object.values(FORMATS).map((format) =>
				imageKeyOf(
					directory,
					`original.${MEDIA_EXTENSIONS[`image/${format}`]}`,
				),
			),
			...Object.keys(declaration.variants).flatMap((name) =>
				declaration.formats.map((format) =>
					imageKeyOf(directory, `${name}.${format}`),
				),
			),
			// Those of a declaration that has changed since.
			...listed.filter((key) => key.startsWith(images)),
		]),
	];
}

const removeAll = async (
	storage: StorageService,
	keys: readonly string[],
): Promise<void> => {
	await Promise.all(keys.map((key) => storage.delete(key)));
};

/** The upload, checked from its header alone: nothing is stored or decoded. */
async function checked(file: Blob, { maxBytes, maxPixels }: ImageDeclaration) {
	const refuse = (reason: string): never => {
		throw new InvalidImage({
			source: "setImage",
			// issues make it a 400, as a file the input refuses
			details: {
				reason,
				issues: [
					{
						code: "invalid_value",
						path: ["file"],
						source: "setImage",
						message: reason,
					},
				],
			},
		});
	};
	if (file.size > maxBytes)
		refuse(`The image has more than ${maxBytes} bytes.`);
	const info = imageInfoOf(new Uint8Array(await file.arrayBuffer()));
	if (info === undefined || !Object.hasOwn(FORMATS, info.type)) {
		return refuse(
			"The file is not an image of the types taken: JPEG, PNG, WebP and AVIF.",
		);
	}
	if (info.width * info.height > maxPixels) {
		refuse(`The image has more than ${maxPixels} pixels.`);
	}
	// As it is shown: an orientation of 5 or more swaps the sides.
	const turned = (info.orientation ?? 1) >= 5;
	return {
		type: info.type,
		width: turned ? info.height : info.width,
		height: turned ? info.width : info.height,
	};
}

/**
 * Puts `next` in the place of the image of the row of `id`, in a write that
 * holds only while the image is the one that was read.
 */
async function swap(
	settings: Settings,
	rows: Rows,
	id: unknown,
	next: ImageValue | undefined,
): Promise<Row> {
	const replaced = eventOf(REPLACED, settings.target);
	for (let attempt = 0; attempt < SWAPS; attempt++) {
		const row = await rows.findById(id);
		if (row === undefined) {
			throw new UseCaseEntityNotFound({
				source: "setImage",
				details: { id },
			} as never);
		}
		// Raised on the row as it was read, which holds the image to remove. A
		// write that fails leaves the event, and the job reads what the row holds.
		if (settings.imageIn(row) !== undefined) raise(row, replaced);
		const saved = await rows.patch(
			row,
			// null clears the key
			{ [settings.key]: next ?? null },
			{ where: { [settings.key]: settings.imageIn(row) } },
		);
		if (saved !== undefined) return saved;
	}
	throw new RepositoryConcurrencyConflict({
		source: "setImage",
		details: { id },
	} as never);
}

/** The options the plugins take of the formula. */
const context = (target: Target, options: Options) => {
	const owner = options.owner as { readonly context: string } | undefined;
	if (owner === undefined) return { steps: [], settings: {} };
	return {
		steps: [
			{
				ensure: "equals",
				value: "$item.ownerId",
				other: `$context.${owner.context}`,
				error: UseCaseEntityNotFound,
			},
		],
		settings: {
			context: blueprintOf(() => ({
				[owner.context]: target.field("ownerId").field,
			})),
		},
	};
};

export const setImage = useCasePluginOf("setImage", {
	description:
		"Stores an uploaded image for the entity of an id: its type, bytes and pixels are read from the file first, and its variants are made by a job after the commit. Experimental.",
	requires: { actions: ["findById", "patch"] },
	compile: (target, options) => {
		const settings = settingsOf(target, options);
		const owner = context(target, options);
		const store = async (id: unknown, file: Blob, run: Run) => {
			const { repository, storage, processor } = run.dependencies;
			// Told to who sends the image, not ten attempts later.
			await processor.ready?.();
			const found = await checked(file, settings.declaration);
			const value: ImageValue = {
				key: uploadKeyOf(
					`${await rowPathOf(settings.entity, id)}/${randomPart()}`,
				),
				...found,
				type: essenceOf(found.type),
				state: "pending",
				variants: {},
			};
			await storage.put(value.key, file, { contentType: value.type });
			try {
				return await swap(settings, repository, id, value);
			} catch (error) {
				// The error of the call is the one that matters.
				await storage.delete(value.key).catch(() => {});
				throw error;
			}
		};
		const stored = eventOf(STORED, target.entity);
		return {
			...metaOf(settings, options, "SetImage"),
			blueprint: blueprintOf((ctx) => ({
				id: target.field("id").field,
				file: ctx.file,
			})),
			response: blueprintOf(() => ({ [settings.as]: target.entity })),
			...owner.settings,
			dependencies: {
				repository: target.repository,
				storage: Storages,
				processor: Processors,
			},
			errors: [UseCaseEntityNotFound],
			steps: [
				{ find: "repository.findById", args: ["$input.id"], as: "item" },
				{ ensure: "exists", value: "$item", error: UseCaseEntityNotFound },
				...owner.steps,
				{
					run: "store",
					fn: store,
					args: ["$item.id", "$input.file"],
					as: "saved",
				},
				// raised on what is answered, which holds the image to work on
				{
					run: "announce",
					fn: (row: Row) => raise(row, stored),
					args: ["$saved"],
				},
				{ return: { [settings.as]: "$saved" } },
			],
		} as unknown as UseCaseCompilation;
	},
});

export const removeImage = useCasePluginOf("removeImage", {
	description:
		"Takes the image of the entity of an id away; its objects are removed by a job after the commit. Experimental.",
	requires: { actions: ["findById", "patch"] },
	compile: (target, options) => {
		const settings = settingsOf(target, options);
		const owner = context(target, options);
		const remove = async (id: unknown, run: Run) => {
			const { repository } = run.dependencies;
			const row = await repository.findById(id);
			return row === undefined || settings.imageIn(row) === undefined
				? row
				: swap(settings, repository, id, undefined);
		};
		return {
			...metaOf(settings, options, "RemoveImage"),
			blueprint: blueprintOf(() => ({ id: target.field("id").field })),
			response: blueprintOf(() => ({ [settings.as]: target.entity })),
			...owner.settings,
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				{ find: "repository.findById", args: ["$input.id"], as: "item" },
				{ ensure: "exists", value: "$item", error: UseCaseEntityNotFound },
				...owner.steps,
				{ run: "remove", fn: remove, args: ["$item.id"], as: "saved" },
				{ return: { [settings.as]: "$saved" } },
			],
		} as unknown as UseCaseCompilation;
	},
});

/** Makes the clean original and the variants of a pending image. */
async function make(
	settings: Settings,
	id: unknown,
	value: ImageValue,
	directory: string,
	{ repository, storage, processor }: Run["dependencies"],
): Promise<Row | undefined> {
	const { declaration, key } = settings;
	const upload = await storage.get(value.key);
	if (upload === undefined) {
		// Another run may have finished, and its upload been removed.
		if (
			settings.imageIn(await settings.read(repository, id))?.key !== value.key
		) {
			return;
		}
		throw new StorageObjectNotFound({
			source: storage.backend,
			details: { key: value.key },
		});
	}
	const bytes = new Uint8Array(await upload.arrayBuffer());
	const { maxPixels } = declaration;
	const write = async (
		file: string,
		made: { readonly bytes: Uint8Array; readonly type: string },
	) => {
		const to = imageKeyOf(directory, file);
		await storage.put(to, new Blob([new Uint8Array(made.bytes)]), {
			contentType: made.type,
		});
		return to;
	};
	// A square of the longer side cuts nothing, whichever way the header said
	// the image is turned: `inside` never enlarges.
	const side = Math.max(value.width, value.height);
	const clean = await processor.process(bytes, {
		width: side,
		height: side,
		fit: "inside",
		format: FORMATS[value.type] as ImageFormat,
		original: true,
		maxPixels,
	});
	const original = await write(
		`original.${MEDIA_EXTENSIONS[clean.type]}`,
		clean,
	);
	const variants: Record<string, StoredVariant> = {};
	for (const [name, variant] of Object.entries(declaration.variants)) {
		for (const format of declaration.formats) {
			const made = await processor.process(bytes, {
				...variant,
				format,
				maxPixels,
			});
			variants[`${name}.${format}`] = {
				key: await write(`${name}.${format}`, made),
				width: made.width,
				height: made.height,
				bytes: made.bytes.length,
			};
		}
	}
	const ready: ImageValue = {
		key: original,
		type: clean.type,
		width: clean.width,
		height: clean.height,
		state: "ready",
		variants,
	};
	const saved = await repository.patch(
		id,
		{ [key]: ready },
		{ where: { [key]: value } },
	);
	if (saved !== undefined) return saved;
	const now = settings.imageIn(await settings.read(repository, id));
	if ((await settings.directoryIn(now, id)) !== directory) {
		await removeAll(storage, keysOf(directory, declaration));
	} else if (now?.state === "pending") {
		throw new RepositoryConcurrencyConflict({
			source: "makeImageVariants",
			details: { id },
		} as never);
	}
	// Else another run of the same image wrote the same keys, and marked it.
	return;
}

export const makeImageVariants = useCasePluginOf("makeImageVariants", {
	description:
		"Rewrites the upload of an image without its metadata and makes its variants: the run of the subscription of illustrated, refused when called otherwise. Experimental.",
	requires: { actions: ["findById", "patch"] },
	compile: (target, options) => {
		const settings = settingsOf(target, options);
		const { key, declaration } = settings;
		const job = async (
			id: unknown,
			image: ImageValue | undefined,
			attempt: number,
			run: Run,
		) => {
			const { repository, storage } = run.dependencies;
			const directory = await settings.directoryIn(image, id);
			if (directory === undefined) return {};
			const row = await settings.read(repository, id);
			const value = settings.imageIn(row);
			if (
				value === undefined ||
				(await settings.directoryIn(value, id)) !== directory
			) {
				// Replaced or removed: what an earlier attempt wrote goes too.
				await removeAll(storage, keysOf(directory, declaration));
				return {};
			}
			if (value.state !== "pending") return {};
			// A soft deleted row takes no write, and may be restored: the
			// delivery fails, to be tried again, and is never done while pending.
			if (row?.isDeleted) {
				throw new RepositoryConcurrencyConflict({
					source: "makeImageVariants",
					details: { id },
				} as never);
			}
			try {
				const saved = await make(
					settings,
					id,
					value,
					directory,
					run.dependencies,
				);
				return saved === undefined ? {} : { saved };
			} catch (error) {
				if (attempt < ATTEMPTS) throw error;
				// The delivery ends as done: this is what is left of why. The file
				// is not told, nor the cause, which may quote it.
				run.dependencies.logger.error("images.failed", {
					entity: settings.entity,
					id,
					error: (error as Error).name,
					reason: (error as Error).message,
				});
				const failed = await repository.patch(
					id,
					{ [key]: { ...value, state: "failed" } },
					{ where: { [key]: value } },
				);
				// deleted while the job ran: see above
				if (
					failed === undefined &&
					(await settings.read(repository, id))?.isDeleted
				) {
					throw error;
				}
				if (failed !== undefined) {
					await removeAll(
						storage,
						keysOf(directory, declaration).filter((each) => each !== value.key),
					);
				}
				// Returned, not thrown: a throw would undo the mark with the call.
				return {};
			}
		};
		const ready = eventOf(READY, target.entity);
		return {
			...metaOf(settings, options, "MakeImageVariants"),
			blueprint: blueprintOf(() => ({
				id: target.field("id").field,
				image: target.field(key).field,
			})),
			// the entity is answered so that what was raised on it is taken
			response: blueprintOf((ctx) => ({
				done: ctx.boolean,
				[settings.as]: ctx.optionalOf(target.entity),
			})),
			dependencies: {
				repository: target.repository,
				storage: Storages,
				processor: Processors,
				delivery: CurrentDelivery,
				logger: Logger,
			},
			errors: [UseCaseEntityNotFound],
			steps: [
				// it decodes an image: only a delivery asks for it
				{
					ensure: "exists",
					value: "$delivery.id",
					error: UseCaseEntityNotFound,
				},
				{
					run: "make",
					fn: job,
					args: ["$input.id", "$input.image", "$delivery.attempt"],
					as: "made",
				},
				{
					run: "announce",
					fn: ({ saved }: { saved?: Row }) => {
						if (saved !== undefined) raise(saved, ready);
						return saved !== undefined;
					},
					args: ["$made"],
					as: "done",
				},
				{ return: { done: "$done", [settings.as]: "$made.saved" } },
			],
		} as unknown as UseCaseCompilation;
	},
});

/** Removes what of an image its row no longer holds. */
export const discardImage = useCasePluginOf("discardImage", {
	description:
		"Removes the objects of an image that its row no longer holds: the run of the subscriptions of illustrated, refused when called otherwise. Experimental.",
	requires: { actions: ["findById", "patch"] },
	compile: (target, options) => {
		const settings = settingsOf(target, options);
		const { key, declaration } = settings;
		const discard = async (
			id: unknown,
			image: ImageValue | undefined,
			run: Run,
		) => {
			const { repository, storage } = run.dependencies;
			const directory = await settings.directoryIn(image, id);
			if (directory === undefined) return;
			const value = settings.imageIn(await settings.read(repository, id));
			// The row decides, not the event: it may have been restored since.
			if ((await settings.directoryIn(value, id)) === directory) {
				if (value?.state === "ready") {
					await storage.delete(uploadKeyOf(directory));
				}
				return;
			}
			await removeAll(storage, keysOf(directory, declaration, image));
		};
		return {
			...metaOf(settings, options, "DiscardImage"),
			blueprint: blueprintOf(() => ({
				id: target.field("id").field,
				image: target.field(key).field,
			})),
			response: blueprintOf((ctx) => ({ done: ctx.boolean })),
			dependencies: {
				repository: target.repository,
				storage: Storages,
				delivery: CurrentDelivery,
			},
			errors: [UseCaseEntityNotFound],
			steps: [
				{
					ensure: "exists",
					value: "$delivery.id",
					error: UseCaseEntityNotFound,
				},
				{ run: "discard", fn: discard, args: ["$input.id", "$input.image"] },
				{ return: { done: true } },
			],
		} as unknown as UseCaseCompilation;
	},
});

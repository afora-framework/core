import type { BlueprintField } from "@afora/core";
import { InvalidStorageRequest } from "../exceptions";
import type { StorageService } from "../types";
import { declarationOf, type ImageValue } from "./field";
import { addressedDirectoryOf, isUploadKey } from "./keys";
import { sizeOf } from "./size";

/** The options of `imageUrls`. */
export interface ImageUrlsOptions {
	/** The field, as the entity holds it: `Post.blueprint.properties.cover`, or what `imageOf` made. */
	readonly field: BlueprintField;
	/** Where the objects are. */
	readonly storage: StorageService;
	/**
	 * Gives the address of the upload as it was sent while there is no
	 * rewritten one: pending or failed. **It holds the metadata of the file,
	 * the place a photo was taken included.** `false` by default.
	 */
	readonly serveOriginal?: boolean;
	/** For how many seconds a signed address is valid, as `storage.url` takes it. */
	readonly expiresIn?: number;
	/**
	 * Where `images/` is served to anyone, such as the address of a public
	 * bucket or of a server of your own: what is under it is addressed as
	 * `<publicUrl>/<key>`, with no signature. An upload never is.
	 */
	readonly publicUrl?: string;
}

/** An address and the size of what it shows. */
export interface ImageAddress {
	/** Absent while there is nothing to show, or the storage gives no address. */
	readonly url?: string;
	readonly width: number;
	readonly height: number;
}

/** What `imageUrls` gives. */
export interface ImageUrls {
	readonly original?: ImageAddress;
	readonly variants: Readonly<
		Record<string, Readonly<Record<string, ImageAddress>>>
	>;
}

/**
 * The addresses of an image and of its variants, for an answer. Until the job
 * has rewritten the image, each place has the size it will have and no
 * address: the upload still holds its metadata. `undefined` for no image.
 * A variant has an address only under `images/`, in the directory of the
 * value's `key`: a key from anywhere else gets none.
 * The storage is private, or public for `images/` alone. Experimental.
 */
export async function imageUrls(
	value: ImageValue | undefined | null,
	{
		field,
		storage,
		serveOriginal = false,
		expiresIn,
		publicUrl,
	}: ImageUrlsOptions,
): Promise<ImageUrls | undefined> {
	const declaration = declarationOf(field);
	if (declaration === undefined) {
		throw new InvalidStorageRequest({
			source: "imageUrls",
			details: { reason: "The field was not made by imageOf or ctx.image." },
		});
	}
	if (value === undefined || value === null) return undefined;
	const addressOf = async (
		key: string,
		{ width, height }: { readonly width: number; readonly height: number },
	): Promise<ImageAddress> => {
		const url =
			publicUrl !== undefined && addressedDirectoryOf(key) !== undefined
				? `${publicUrl.replace(/\/+$/, "")}/${key.split("/").map(encodeURIComponent).join("/")}`
				: await storage.url(
						key,
						expiresIn === undefined ? undefined : { expiresIn },
					);
		return url === undefined ? { width, height } : { url, width, height };
	};
	// An upload is under `uploads/`: only the job writes under `images/`.
	const directory = addressedDirectoryOf(value.key);
	const shown =
		directory !== undefined || (serveOriginal && isUploadKey(value.key));
	const original = shown ? await addressOf(value.key, value) : undefined;
	const variants: Record<string, Record<string, ImageAddress>> = {};
	for (const [name, variant] of Object.entries(declaration.variants)) {
		const formats: Record<string, ImageAddress> = {};
		for (const format of declaration.formats) {
			const made = value.variants[`${name}.${format}`];
			if (made !== undefined) {
				formats[format] =
					directory !== undefined &&
					addressedDirectoryOf(made.key) === directory
						? await addressOf(made.key, made)
						: { width: made.width, height: made.height };
				continue;
			}
			const url = original?.url;
			const size = sizeOf(value.width, value.height, variant);
			formats[format] = url === undefined ? size : { url, ...size };
		}
		variants[name] = formats;
	}
	return original === undefined ? { variants } : { original, variants };
}

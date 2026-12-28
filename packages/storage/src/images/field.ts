import { type PropertyClass, propertyOf } from "@afora/core";
import { type TUnsafe, Type } from "typebox";
import { InvalidStorageDeclaration } from "../exceptions";

/** The formats a variant may be written in. Experimental. */
export type ImageFormat = "webp" | "avif" | "jpeg" | "png";

/**
 * How a variant fits its box, none of them enlarging the image: `cover` fills
 * it and cuts what passes, `contain` fits inside it and pads the rest, and
 * `inside` fits inside it and keeps its own shape. Experimental.
 */
export type ImageFit = "cover" | "contain" | "inside";

/** One variant of an image: its box, of 1 to 4096 pixels a side. Experimental. */
export interface ImageVariant {
	readonly width: number;
	/** Without it, the width alone limits the image. */
	readonly height?: number;
	/** `"inside"` by default. */
	readonly fit?: ImageFit;
}

/** What `imageOf` takes. Experimental. */
export interface ImageOptions {
	/** 1 to 10 variants, by name: letters, digits, `_` and `-`, a letter first. */
	readonly variants: Readonly<Record<string, ImageVariant>>;
	/** 1 to 3 formats, each variant written in every one. */
	readonly formats: readonly ImageFormat[];
	/** The largest upload, in bytes: 10,000,000 by default. */
	readonly maxBytes?: number;
	/** The most pixels of an upload, width times height: 24,000,000 by default. */
	readonly maxPixels?: number;
}

/** What an image field stores of a variant that was made. Experimental. */
export interface StoredVariant {
	readonly key: string;
	readonly width: number;
	readonly height: number;
	readonly bytes: number;
}

/** What an image field stores: keys and sizes, no bytes. Experimental. */
export interface ImageValue {
	/** The key of the original. */
	readonly key: string;
	/** The media type of the original. */
	readonly type: string;
	readonly width: number;
	readonly height: number;
	readonly state: "pending" | "ready" | "failed";
	/** The variants made, by `"<name>.<format>"`. */
	readonly variants: Readonly<Record<string, StoredVariant>>;
}

/** An `ImageOptions` with its defaults filled in. */
export interface ImageDeclaration {
	readonly variants: Readonly<
		Record<string, ImageVariant & { readonly fit: ImageFit }>
	>;
	readonly formats: readonly ImageFormat[];
	readonly maxBytes: number;
	readonly maxPixels: number;
}

const DECLARATION = Symbol.for("afora.storage.image");

const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const FORMATS: readonly string[] = ["webp", "avif", "jpeg", "png"];
const FITS: readonly string[] = ["cover", "contain", "inside"];

function refuse(reason: string): never {
	throw new InvalidStorageDeclaration({
		source: "imageOf",
		details: { reason },
	});
}

/** `value`, when it is an object with no key but those of `keys`. */
function shapeOf(
	what: string,
	value: unknown,
	keys?: readonly string[],
): Readonly<Record<string, unknown>> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		refuse(`${what} is an object.`);
	}
	const unknown = keys && Object.keys(value).find((key) => !keys.includes(key));
	if (unknown !== undefined) refuse(`${what} takes no "${unknown}".`);
	return value as Readonly<Record<string, unknown>>;
}

/** `value`, when it is a whole number from 1 to `max`. */
function wholeOf(what: string, value: unknown, max: number): number {
	if (!Number.isSafeInteger(value) || !((value as number) >= 1)) {
		refuse(`${what} is a whole number of at least 1.`);
	}
	if ((value as number) > max) refuse(`${what} is at most ${max}.`);
	return value as number;
}

function variantOf(name: string, given: unknown) {
	const what = `The variant "${name}"`;
	if (!NAME.test(name)) {
		refuse(
			`${what} has a name of 1 to 64 letters, digits, "_" and "-", a letter first.`,
		);
	}
	const {
		width,
		height,
		fit = "inside",
	} = shapeOf(what, given, ["width", "height", "fit"]);
	if (!FITS.includes(fit as string)) {
		refuse(`${what} has a fit of ${FITS.join(", ")}.`);
	}
	return Object.freeze({
		width: wholeOf(`${what}: width`, width, 4096),
		...(height === undefined
			? {}
			: { height: wholeOf(`${what}: height`, height, 4096) }),
		fit: fit as ImageFit,
	});
}

function declare(options: ImageOptions): ImageDeclaration {
	const given = shapeOf("What imageOf takes", options, [
		"variants",
		"formats",
		"maxBytes",
		"maxPixels",
	]);
	const variants = Object.entries(shapeOf("variants", given.variants));
	if (variants.length < 1 || variants.length > 10) {
		refuse("variants names 1 to 10 of them.");
	}
	const { formats } = given;
	if (
		!Array.isArray(formats) ||
		formats.length < 1 ||
		formats.length > 3 ||
		new Set(formats).size !== formats.length ||
		!formats.every((format) => FORMATS.includes(format))
	) {
		refuse(`formats lists 1 to 3 of ${FORMATS.join(", ")}, each once.`);
	}
	const {
		maxBytes = 10_000_000,
		maxPixels = 24_000_000,
	}: { maxBytes?: unknown; maxPixels?: unknown } = given;
	return Object.freeze({
		variants: Object.freeze(
			Object.fromEntries(
				variants.map(([name, variant]) => [name, variantOf(name, variant)]),
			),
		),
		formats: Object.freeze([...formats] as ImageFormat[]),
		maxBytes: wholeOf("maxBytes", maxBytes, Number.MAX_SAFE_INTEGER),
		maxPixels: wholeOf("maxPixels", maxPixels, Number.MAX_SAFE_INTEGER),
	});
}

const Side = Type.Integer({ minimum: 1 });
const Key = Type.String({ minLength: 1, maxLength: 1024 });
const Value = Type.Object(
	{
		key: Key,
		type: Type.String({ maxLength: 255 }),
		width: Side,
		height: Side,
		state: Type.Union([
			Type.Literal("pending"),
			Type.Literal("ready"),
			Type.Literal("failed"),
		]),
		// Any name: a row stored before the declaration changed still reads.
		variants: Type.Record(
			Type.String(),
			Type.Object(
				{ key: Key, width: Side, height: Side, bytes: Side },
				{ additionalProperties: false },
			),
		),
	},
	{ additionalProperties: false },
);

/** A class declared with `imageOf`. Experimental. */
export type ImageFieldClass = PropertyClass<TUnsafe<ImageValue>, ImageValue>;

/**
 * A field that holds an image kept in a storage: the key, type and size of the
 * original, and those of each variant made of it. It stores data, never the
 * bytes, so make it optional (`optionalOf`) where no file has been sent yet.
 * Experimental.
 *
 * @throws {@link InvalidStorageDeclaration} for options out of their limits.
 *
 * @example
 * ```ts
 * const Cover = imageOf({
 * 	variants: { thumb: { width: 200, height: 200, fit: "cover" } },
 * 	formats: ["webp"],
 * });
 * ```
 */
export function imageOf(options: ImageOptions): ImageFieldClass {
	const Property = propertyOf({
		name: "image",
		schema: Type.Unsafe<ImageValue>(Value),
	});
	// A static: the optional form of the class inherits it.
	Object.defineProperty(Property, DECLARATION, { value: declare(options) });
	return Property;
}

/** What the class of an image field declares, or `undefined` for another field. */
export function declarationOf(field: unknown): ImageDeclaration | undefined {
	return typeof field === "function"
		? (field as { [DECLARATION]?: ImageDeclaration })[DECLARATION]
		: undefined;
}

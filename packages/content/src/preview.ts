/**
 * `previewable`: a signed link that shows a draft to whoever has it, for a
 * time. Nothing is stored: the token says what it opens and until when, and
 * its signature that this application said so. HMAC-SHA-256 by Web Crypto.
 */
import {
	blueprintOf,
	ExceptionLayers,
	environmentOf,
	exceptionOf,
	Forbidden,
	JsonProperty,
	optionalOf,
	type ServiceFactory,
	StringProperty,
	serviceOf,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import { useCaseTargetOf } from "@afora/core/experimental";
import { type Entry, entryOf, valuesOf } from "./revisions";
import { fields, metaOf, type RunOptions, type Target } from "./shared";

/** What signs and checks the preview links. */
export interface PreviewSigning {
	sign(text: string): Promise<string>;
	verify(text: string, signature: string): Promise<boolean>;
}

/** The service `previewable` signs with: give it `previewSigner({ secret })`. */
export const PreviewSigner = serviceOf<PreviewSigning>("previewSigner");

/** A secret too short, or not text. It never holds the secret. */
export const InvalidPreviewSecret = exceptionOf({
	layer: ExceptionLayers.Application,
	name: "InvalidPreviewSecret",
	message: () =>
		"The secret of previewSigner is text of 32 characters at least.",
});

/** The fewest characters a secret has. */
const SHORTEST = 32;

const encoder = new TextEncoder();

const base64Url = (bytes: ArrayBuffer): string =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");

const bytesOf = (text: string) =>
	Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (one) =>
		one.charCodeAt(0),
	);

function signingWith(secret: unknown): () => PreviewSigning {
	if (typeof secret !== "string" || secret.length < SHORTEST) {
		throw new InvalidPreviewSecret({ source: "previewSigner" });
	}
	let key: Promise<CryptoKey> | undefined;
	const keyOf = () => {
		key ??= crypto.subtle.importKey(
			"raw",
			encoder.encode(secret),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign", "verify"],
		);
		return key;
	};
	// No key of it holds the secret, so that printing it shows nothing.
	const signing: PreviewSigning = Object.freeze({
		sign: async (text: string) =>
			base64Url(
				await crypto.subtle.sign("HMAC", await keyOf(), encoder.encode(text)),
			),
		// Compared by Web Crypto, in constant time.
		verify: async (text: string, signature: string) =>
			crypto.subtle.verify(
				"HMAC",
				await keyOf(),
				bytesOf(signature),
				encoder.encode(text),
			),
	});
	return () => signing;
}

/**
 * The signer of preview links: `secret` is the text, of 32 characters at
 * least, or `{ env }`, the process variable that holds it, which is how an
 * `afora.json` gives it. Experimental.
 */
export function previewSigner(options: {
	readonly secret: string | { readonly env: string };
}): ServiceFactory<PreviewSigning> {
	const { secret } = options;
	if (typeof secret !== "object" || secret === null) {
		return signingWith(secret);
	}
	const Variables = environmentOf(
		blueprintOf((ctx) => ({ [secret.env]: ctx.string })),
	);
	// One signer for each secret read, so that its key is imported once.
	let last: { secret: string; signing: PreviewSigning } | undefined;
	return serviceFactoryOf({
		name: "previewSigner",
		options: { secret: { env: secret.env } },
		create: (scope) => {
			const read = (
				scope.environment(Variables) as Readonly<Record<string, string>>
			)[secret.env] as string;
			if (last?.secret !== read) {
				last = { secret: read, signing: signingWith(read)() };
			}
			return last.signing;
		},
	});
}

/** The shortest and the longest a link lasts, and how long one lasts by default, in seconds. */
const MINUTE = 60;
const MOST = 30 * 24 * 60 * MINUTE;
const DAY = 24 * 60 * MINUTE;

/** `v1.<expires, in seconds>.<signature>`, the signature in its one canonical spelling. */
const TOKEN = /^v1\.([0-9]{1,12})\.([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/;

/** What is signed: each part after its length, so that no two sets of them read alike. */
const signed = (
	entity: string,
	entryId: string,
	tenant: string,
	expires: string,
): string =>
	`afora.preview:v1${[entity, entryId, tenant, expires]
		.map((part) => `|${part.length}:${part}`)
		.join("")}`;

const signerOf = ({ dependencies }: RunOptions) =>
	dependencies.signer as PreviewSigning;

const secondsOf = (now: string): number => Math.floor(Date.parse(now) / 1000);

/** The tenant of the call, when the repositories have a scope. */
const tenantOf = (target: Target, context: object | null): string =>
	target.scope === undefined
		? ""
		: String(
				(context as Readonly<Record<string, unknown>> | null)?.[
					target.scope.context
				] ?? "",
			);

/** The context as an argument of a step, `null` for a repository with no scope, which declares none. */
const contextOf = (target: Target): "$context" | null =>
	target.scope === undefined ? null : "$context";

const expiresIn = blueprintOf((ctx) => ({
	seconds: ctx.integer({ min: MINUTE, max: MOST }),
})).properties.seconds;

/** A link to the draft of an entry, for a time. */
export const previewLink = useCasePluginOf("previewLink", {
	description:
		"A token that shows the draft of an entry to whoever has it, until it ends: from a minute to 30 days, a day by default. It cannot be taken back.",
	requires: { actions: [], plugins: ["revisioned"] },
	compile: (target, options) => {
		const { entries, entry } = entryOf(target, ["findById"]);
		const link = async (
			input: { entryId: string; expiresIn?: number },
			now: string,
			context: object | null,
			run: RunOptions,
		) => {
			const expires = String(secondsOf(now) + (input.expiresIn ?? DAY));
			const signature = await signerOf(run).sign(
				signed(
					entry.entityName,
					input.entryId,
					tenantOf(target, context),
					expires,
				),
			);
			return {
				token: `v1.${expires}.${signature}`,
				expiresAt: new Date(Number(expires) * 1000).toISOString(),
			};
		};
		return {
			...metaOf(target, options, "PreviewLink"),
			blueprint: fields(() => ({
				entryId: entry.field("id").field,
				expiresIn: optionalOf(expiresIn),
			})),
			response: fields(() => ({
				token: StringProperty,
				expiresAt: StringProperty,
			})),
			dependencies: {
				repository: target.repository,
				entries,
				signer: PreviewSigner,
			},
			errors: [UseCaseEntityNotFound],
			steps: [
				{ find: "entries.findById", args: ["$input.entryId"], as: "item" },
				{ ensure: "exists", value: "$item", error: UseCaseEntityNotFound },
				{
					run: "link",
					fn: link,
					args: ["$input", "$now", contextOf(target)],
					as: "made",
				},
				{ return: "$made" },
			],
		};
	},
});

/** The draft of an entry, for whoever has its link. */
export const preview = useCasePluginOf("preview", {
	description:
		"The draft of an entry, for a token of previewLink: a 403 for one that ended, was changed or is of another entry or tenant.",
	requires: { actions: [], plugins: ["revisioned"] },
	compile: (target, options) => {
		const { entries, entry, declared, described } = entryOf(target, [
			"findById",
		]);
		const check = async (
			input: { entryId: string; token: string },
			now: string,
			context: object | null,
			run: RunOptions,
		) => {
			const [, expires, signature] = TOKEN.exec(input.token) ?? [];
			// One refusal for all of them: which it was is not told.
			const open =
				expires !== undefined &&
				(await signerOf(run).verify(
					signed(
						entry.entityName,
						input.entryId,
						tenantOf(target, context),
						expires,
					),
					signature as string,
				)) &&
				secondsOf(now) < Number(expires);
			if (!open) {
				throw new Forbidden({
					source: "preview",
					details: { reason: "scope" },
				});
			}
			return true;
		};
		const draft = (item: Entry) => ({
			entryId: item.id,
			values: valuesOf(declared, item),
		});
		return {
			...metaOf(target, options, "Preview"),
			...described(
				"The draft of an entry, for a token of previewLink: a 403 for one that ended, was changed or is of another entry or tenant.",
			),
			blueprint: fields(() => ({
				entryId: useCaseTargetOf(entries).field("id").field,
				token: StringProperty,
			})),
			response: fields(() => ({
				entryId: StringProperty,
				values: JsonProperty,
			})),
			dependencies: {
				repository: target.repository,
				entries,
				signer: PreviewSigner,
			},
			errors: [Forbidden, UseCaseEntityNotFound],
			steps: [
				// Before anything is read: without its token, nothing is told.
				{
					run: "check",
					fn: check,
					args: ["$input", "$now", contextOf(target)],
					as: "open",
				},
				{ find: "entries.findById", args: ["$input.entryId"], as: "item" },
				{ ensure: "exists", value: "$item", error: UseCaseEntityNotFound },
				{ run: "draft", fn: draft, args: ["$item"], as: "found" },
				{ return: "$found" },
			],
		};
	},
});

/**
 * The service catalog of the package, the `"afora".services` field of its
 * package.json (`--services @afora/content`).
 */
export const services = [
	{
		name: "previewSigner",
		module: "@afora/content",
		export: "previewSigner",
		methods: { sign: 1, verify: 2 },
		description:
			"Signs the preview links of previewable with HMAC-SHA-256. The secret, of 32 characters at least, is read from the process variable secret names.",
		options: {
			type: "object",
			additionalProperties: false,
			required: ["secret"],
			properties: {
				secret: {
					type: "object",
					additionalProperties: false,
					required: ["env"],
					properties: { env: { type: "string" } },
				},
			},
		},
	},
] as const;

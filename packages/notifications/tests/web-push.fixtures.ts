import {
	createDecipheriv,
	createECDH,
	hkdfSync,
	randomBytes,
} from "node:crypto";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { NotificationFormulas } from "../src/index";
import { pushSubscriptionsOf } from "../src/web-push";

const text = (value: string) => Buffer.from(value, "base64url");

/** The inputs and the result of the example of RFC 8291, section 5 and appendix A. */
export const RFC = {
	plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
	asPublic:
		"BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
	asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
	uaPublic:
		"BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
	uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
	salt: "DGv6ra1nlYgDCS1FRnbzlw",
	auth: "BTBZMqHH6r4Tts7J_aSIgg",
	body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
} as const;

/** A P-256 key pair as base64url, the private one as its 32 bytes. */
export function keys() {
	const pair = createECDH("prime256v1");
	pair.generateKeys();
	const scalar = pair.getPrivateKey();
	return {
		publicKey: pair.getPublicKey().toString("base64url"),
		privateKey: Buffer.concat([
			Buffer.alloc(32 - scalar.length),
			scalar,
		]).toString("base64url"),
		pair,
	};
}

/** A device of a browser: what it subscribes with, and what reads its messages. */
export function device(endpoint: string) {
	const { publicKey, pair } = keys();
	const auth = randomBytes(16);
	return {
		subscription: {
			endpoint,
			p256dh: publicKey,
			auth: auth.toString("base64url"),
		},
		/** What the browser does with the body, by RFC 8291 with `node:crypto`. */
		read(body: Uint8Array): string {
			const bytes = Buffer.from(body);
			const salt = bytes.subarray(0, 16);
			const sender = bytes.subarray(21, 21 + (bytes[20] as number));
			const sealed = bytes.subarray(21 + sender.length);
			const derive = (ikm: Buffer, by: Buffer, info: Buffer, size: number) =>
				Buffer.from(hkdfSync("sha256", ikm, by, info, size));
			const ikm = derive(
				pair.computeSecret(sender),
				auth,
				Buffer.concat([
					Buffer.from("WebPush: info\0"),
					text(publicKey),
					sender,
				]),
				32,
			);
			const open = createDecipheriv(
				"aes-128-gcm",
				derive(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
				derive(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
			);
			open.setAuthTag(sealed.subarray(-16));
			const plain = Buffer.concat([
				open.update(sealed.subarray(0, -16)),
				open.final(),
			]);
			return plain.subarray(0, plain.lastIndexOf(2)).toString();
		},
	};
}

/** A push service: keeps what reaches it, and answers as told. */
export function pushService() {
	const requests: { url: string; init: RequestInit; body: Uint8Array }[] = [];
	const statuses = new Map<string, number>();
	return {
		requests,
		statuses,
		fetch: async (url: string | URL | Request, init?: RequestInit) => {
			requests.push({
				url: String(url),
				init: init as RequestInit,
				body: init?.body as Uint8Array,
			});
			return new Response("answer of the service", {
				status: statuses.get(String(url)) ?? 201,
			});
		},
	};
}

export const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123";

/** An application where each caller subscribes their devices. */
export function devicesOf(
	logger?: { write(entry: unknown): void },
	on: { provider?: unknown; transaction?: boolean } = {},
) {
	class Device extends entityOf(
		blueprintOf(() => ({})),
		{
			name: "Device",
			formulas: [NotificationFormulas.context.pushSubscriptions({})],
		},
	) {}
	const Devices = repositoryOf({
		entity: Device,
		actions: [
			"findById",
			"findByEndpoint",
			"findMany",
			"findPage",
			"count",
			"create",
			"delete",
		],
	});
	const Phone = commandOf({
		name: "Phone",
		...(on.transaction ? { transaction: true } : {}),
		context: blueprintOf((ctx) => ({ userId: ctx.string })),
		useCases: resourceOf(Devices, {
			path: "/devices",
			actions: ["list", "delete"],
		}),
	});
	const app = applicationOf({
		name: "phones",
		provider: (on.provider ?? inMemoryProvider()) as never,
		entities: { Device },
		repositories: { Devices },
		commands: { Phone },
		...(logger ? { log: { providers: [logger], level: "debug" } } : {}),
		// biome-ignore lint/suspicious/noExplicitAny: an application made as never
	} as never) as any;
	return {
		Entity: Device,
		run: (name: string, input: unknown, userId = "ana") =>
			app.commands.Phone.run(name, input, {
				context: { userId },
			}) as Promise<unknown>,
		stored: pushSubscriptionsOf(() => app.repositories.Devices),
		/** A row as two subscriptions at once may leave it, past the limit. */
		keep: (subscription: object, createdAt: string, owner = "ana") =>
			app.repositories.Devices.create(
				new Device({ ...subscription, owner, createdAt } as never),
			) as Promise<unknown>,
	};
}

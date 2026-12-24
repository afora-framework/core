import { type MoneyValue, moneyFromDecimal, moneyToDecimal } from "@afora/core";
import type { WebhookOptions } from "@afora/core/adapters";
import { hasControlCharacter, headerValueOf } from "../checks";
import {
	InvalidPaymentDeclaration,
	InvalidPaymentResponse,
	PaymentDeclined,
	PaymentNotFound,
} from "../exceptions";
import { paymentGatewayOf } from "../gateway";
import { pix } from "../methods";
import { txidOf } from "../pix";
import type {
	Payment,
	PaymentEvent,
	PaymentGateway,
	PaymentStatus,
	Refund,
} from "../types";
import {
	base64Of,
	checkedWebhook,
	jsonBodyOf,
	verifiedOrThrow,
} from "../webhook";
import {
	call,
	type Fetch,
	failed,
	formOf,
	objectOf,
	withoutTrailingSlashes,
} from "./http";

/** The OAuth2 client credentials of a Pix API. */
export interface ApiPixOAuth {
	/** The token endpoint; `<baseUrl>/oauth/token` by default. */
	readonly tokenUrl?: string;
	readonly clientId: string;
	readonly clientSecret: string;
	/** The scopes, space separated (`"cob.write cob.read pix.write pix.read"`). */
	readonly scope?: string;
}

/** What {@link apiPix} takes. */
export interface ApiPixOptions {
	/** The base URL of the API, with its version path (`https://pix.example.com/api/v2`). */
	readonly baseUrl: string;
	readonly oauth: ApiPixOAuth;
	/** The Pix key the charges are paid to. */
	readonly key: string;
	/**
	 * The `fetch` to call. Mutual TLS comes from here: a `fetch` that presents
	 * the client certificate (Bun's `tls` option, an undici `Agent`, a
	 * Workers mTLS binding). The global one by default.
	 */
	readonly fetch?: Fetch;
	/** The gateway name; `"apiPix"` by default. */
	readonly name?: string;
	/** Seconds an immediate charge stays payable; 3600 by default. */
	readonly expiresIn?: number;
	/** Days a charge with a due date is still payable after it; 30 by default. */
	readonly daysAfterDue?: number;
	/**
	 * How webhook requests are signed, on top of the mutual TLS the
	 * specification asks of the server: one of the schemes of
	 * `@afora/core/adapters` (usually `"hmac-sha256"` with its `header`),
	 * and the `secrets`. Without it `verifyWebhook` is not declared.
	 */
	readonly webhook?: Omit<WebhookOptions, "secret" | "unknownKeys"> & {
		readonly secrets: readonly string[];
	};
}

type Json = Record<string, unknown>;

const brl = (value: unknown): MoneyValue => ({
	amount: typeof value === "string" ? moneyFromDecimal(value, "BRL") : 0,
	currency: "BRL",
});

/**
 * A payment gateway for the `pix` method over the Pix API of the
 * specification of the Banco Central do Brasil, for any provider that
 * follows it: `PUT /cob/{txid}` (immediate) and `PUT /cobv/{txid}` (with a
 * due date), `GET` of both, refunds by `PUT /pix/{e2eid}/devolucao/{id}`,
 * and the webhook body (`{ "pix": [...] }`). Tokens come from OAuth2 client
 * credentials and are kept until they expire. The package imports no
 * runtime module: mutual TLS is the `fetch` the application passes.
 *
 * Experimental: see the promotion condition in `docs/payments.md`.
 */
export function apiPix(options: ApiPixOptions): PaymentGateway<typeof pix> {
	const name = options?.name ?? "apiPix";
	const fail = (reason: string): never => {
		throw new InvalidPaymentDeclaration({ source: name, details: { reason } });
	};
	if (
		typeof options?.baseUrl !== "string" ||
		!/^https?:\/\//.test(options.baseUrl)
	) {
		fail("apiPix needs the baseUrl of the API.");
	}
	if (!options.oauth?.clientId || !options.oauth?.clientSecret) {
		fail("apiPix needs the OAuth2 clientId and clientSecret.");
	}
	for (const key of ["clientId", "clientSecret"] as const) {
		if (hasControlCharacter(String(options.oauth[key]))) {
			fail(
				`The OAuth2 ${key} of apiPix has a line break or another control character.`,
			);
		}
	}
	if (typeof options.key !== "string" || options.key.length === 0) {
		fail("apiPix needs the Pix key the charges are paid to.");
	}
	const base = withoutTrailingSlashes(options.baseUrl);
	const fetcher: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
	const tokenUrl = options.oauth.tokenUrl ?? `${base}/oauth/token`;
	let token: { readonly value: string; readonly until: number } | undefined;

	async function accessToken(): Promise<string> {
		if (token !== undefined && token.until > Date.now()) return token.value;
		const basic = base64Of(
			new TextEncoder().encode(
				`${options.oauth.clientId}:${options.oauth.clientSecret}`,
			),
		);
		const { status, body } = await call(name, fetcher, tokenUrl, {
			method: "POST",
			headers: {
				authorization: `Basic ${basic}`,
				"content-type": "application/x-www-form-urlencoded",
			},
			body: formOf({
				grant_type: "client_credentials",
				scope: options.oauth.scope,
			}),
		});
		const json = objectOf(body);
		if (status !== 200 || typeof json.access_token !== "string") {
			return failed(name, status, "The OAuth2 token request failed.");
		}
		const value = headerValueOf(json.access_token);
		if (value === undefined) {
			return failed(
				name,
				status,
				"The OAuth2 token has a character a header does not take.",
			);
		}
		const seconds = typeof json.expires_in === "number" ? json.expires_in : 300;
		token = {
			value,
			until: Date.now() + Math.max(0, seconds - 30) * 1000,
		};
		return token.value;
	}

	async function request(
		method: "GET" | "PUT",
		path: string,
		body?: unknown,
	): Promise<{ readonly status: number; readonly json: Json }> {
		const headers: Record<string, string> = {
			authorization: `Bearer ${await accessToken()}`,
		};
		if (body !== undefined) headers["content-type"] = "application/json";
		const answer = await call(name, fetcher, `${base}${path}`, {
			method,
			headers,
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		return { status: answer.status, json: objectOf(answer.body) };
	}

	const problem = (status: number, json: Json): never => {
		if (status === 400 || status === 422) {
			throw new PaymentDeclined({
				source: name,
				details: {
					gateway: name,
					...(typeof json.detail === "string" ? { reason: json.detail } : {}),
				},
			});
		}
		return failed(
			name,
			status,
			typeof json.title === "string" ? json.title : undefined,
		);
	};

	function paymentOf(charge: Json): Payment {
		const txid = charge.txid;
		if (typeof txid !== "string") {
			throw new InvalidPaymentResponse({
				source: name,
				details: { gateway: name, reason: "A charge without a txid." },
			});
		}
		const amount = brl(objectOf(charge.valor).original);
		const received = Array.isArray(charge.pix)
			? (charge.pix as unknown[]).map(objectOf)
			: [];
		let captured = 0;
		let refunded = 0;
		for (const item of received) {
			captured += brl(item.valor).amount;
			const refunds = Array.isArray(item.devolucoes)
				? (item.devolucoes as unknown[])
				: [];
			for (const refund of refunds.map(objectOf)) {
				if (refund.status !== "NAO_REALIZADO")
					refunded += brl(refund.valor).amount;
			}
		}
		let status: PaymentStatus = "pending";
		if (charge.status === "CONCLUIDA") {
			status = refunded > 0 && refunded >= captured ? "refunded" : "paid";
		} else if (
			charge.status === "REMOVIDA_PELO_USUARIO_RECEBEDOR" ||
			charge.status === "REMOVIDA_PELO_PSP"
		) {
			status = "cancelled";
		}
		const endToEndId = received[0]?.endToEndId;
		return {
			id: txid,
			method: "pix",
			status,
			amount,
			captured: { amount: captured, currency: "BRL" },
			refunded: { amount: refunded, currency: "BRL" },
			...(typeof endToEndId === "string" ? { endToEndId } : {}),
		};
	}

	const webhook =
		options.webhook === undefined
			? undefined
			: (() => {
					const { secrets, ...scheme } = options.webhook;
					return {
						scheme,
						secrets: checkedWebhook(name, `${name} webhook`, scheme, secrets),
					};
				})();

	return paymentGatewayOf({
		name,
		methods: [pix],
		async charge(intent) {
			const input = intent.input as {
				txid?: string;
				expiresIn?: number;
				dueDate?: string;
				payer?: { name: string; taxId: string };
			};
			const txid = input.txid ?? txidOf();
			const valor = { original: moneyToDecimal(intent.amount.amount, "BRL") };
			const due = input.dueDate !== undefined;
			const payer = input.payer
				? {
						[input.payer.taxId.length === 11 ? "cpf" : "cnpj"]:
							input.payer.taxId,
						nome: input.payer.name,
					}
				: undefined;
			const body = due
				? {
						calendario: {
							dataDeVencimento: input.dueDate,
							validadeAposVencimento: options.daysAfterDue ?? 30,
						},
						devedor: payer,
						valor,
						chave: options.key,
						...(intent.description
							? { solicitacaoPagador: intent.description }
							: {}),
					}
				: {
						calendario: {
							expiracao: input.expiresIn ?? options.expiresIn ?? 3600,
						},
						...(payer ? { devedor: payer } : {}),
						valor,
						chave: options.key,
						...(intent.description
							? { solicitacaoPagador: intent.description }
							: {}),
					};
			const { status, json } = await request(
				"PUT",
				`/${due ? "cobv" : "cob"}/${encodeURIComponent(txid)}`,
				body,
			);
			if (status !== 200 && status !== 201) return problem(status, json);
			const calendar = objectOf(json.calendario);
			const brCode = json.pixCopiaECola;
			const expiresAt = due
				? `${String(calendar.dataDeVencimento ?? input.dueDate)}T23:59:59.000Z`
				: new Date(
						Date.parse(String(calendar.criacao ?? new Date().toISOString())) +
							Number(calendar.expiracao ?? 3600) * 1000,
					).toISOString();
			return {
				id: String(json.txid ?? txid),
				status: "pending",
				instructions: { txid: String(json.txid ?? txid), brCode, expiresAt },
			};
		},
		async find(id) {
			for (const kind of ["cob", "cobv"]) {
				const { status, json } = await request(
					"GET",
					`/${kind}/${encodeURIComponent(id)}`,
				);
				if (status === 200) return paymentOf(json);
				if (status !== 404) return problem(status, json);
			}
			throw new PaymentNotFound({
				source: name,
				details: { gateway: name, id },
			});
		},
		capabilities: {
			async refund(payment, { amount, id }): Promise<Refund> {
				const { status, json } = await request(
					"PUT",
					`/pix/${encodeURIComponent(payment.endToEndId as string)}/devolucao/${encodeURIComponent(id)}`,
					{ valor: moneyToDecimal(amount.amount, "BRL") },
				);
				if (status === 404) {
					throw new PaymentNotFound({
						source: name,
						details: { gateway: name, id: payment.endToEndId as string },
					});
				}
				if (status !== 200 && status !== 201) return problem(status, json);
				return {
					id: String(json.id ?? id),
					paymentId: payment.id,
					method: "pix",
					amount: brl(json.valor),
					status:
						json.status === "DEVOLVIDO"
							? "succeeded"
							: json.status === "NAO_REALIZADO"
								? "failed"
								: "pending",
				};
			},
			...(webhook === undefined
				? {}
				: {
						async verifyWebhook(request) {
							await verifiedOrThrow(
								name,
								webhook.scheme,
								webhook.secrets,
								request,
							);
							return eventsOf(jsonBodyOf(name, request));
						},
					}),
		},
	});
}

/** The events of a Pix webhook body: a payment per item, a refund per devolução. */
function eventsOf(body: unknown): readonly PaymentEvent[] {
	const items = objectOf(body).pix;
	if (!Array.isArray(items)) return [];
	const events: PaymentEvent[] = [];
	for (const item of items.map(objectOf)) {
		const endToEndId = item.endToEndId;
		if (typeof endToEndId !== "string") continue;
		const paymentId = typeof item.txid === "string" ? item.txid : endToEndId;
		const refunds = Array.isArray(item.devolucoes)
			? (item.devolucoes as unknown[]).map(objectOf)
			: [];
		if (refunds.length === 0) {
			events.push({
				type: "paid",
				id: endToEndId,
				method: "pix",
				paymentId,
				amount: brl(item.valor),
				endToEndId,
			});
			continue;
		}
		for (const refund of refunds) {
			if (refund.status !== "DEVOLVIDO") continue;
			events.push({
				type: "refunded",
				id: `${endToEndId}:${String(refund.id)}`,
				method: "pix",
				paymentId,
				amount: brl(refund.valor),
				refundId: String(refund.id),
			});
		}
	}
	return events;
}

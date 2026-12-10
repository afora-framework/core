/**
 * A Pix API in memory, in the format of the specification of the Banco
 * Central do Brasil (API Pix v2): OAuth2 client credentials at
 * `/oauth/token`, `PUT`/`GET` `/cob/{txid}` and `/cobv/{txid}`, refunds at
 * `PUT /pix/{e2eid}/devolucao/{id}`, errors as problem details. It records
 * every request, so a test can check that none was made.
 */
import { createHmac } from "node:crypto";
import {
	brCodeOf,
	type PaymentEvent,
	type PaymentWebhookRequest,
} from "@afora/payments";
import cobAnswer from "./api-pix/cob.json";
import devolucaoAnswer from "./api-pix/devolucao.json";
import notFound from "./api-pix/problem-not-found.json";
import tokenAnswer from "./api-pix/token.json";

export const API_PIX_BASE = "https://pix.psp.example/api/v2";
export const API_PIX_CLIENT = {
	clientId: "client-fixture",
	clientSecret: "secret-fixture",
};
export const API_PIX_KEY = "6a8e1f3c-2b4d-4e5f-9a7b-1c2d3e4f5a6b";
export const API_PIX_WEBHOOK_SECRET = "pix-webhook-secret-fixture";

type Json = Record<string, unknown>;

let sequence = 0;
const clone = <T>(value: T): T => structuredClone(value);

export interface ApiPixServer {
	readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
	readonly requests: { method: string; path: string; body: string }[];
	holds(txid: string): boolean;
	/** A payer pays the charge: `CONCLUIDA`, with one Pix and its end-to-end id. */
	settle(txid: string): void;
}

/** The servers made so far, to settle a charge by its txid. */
export const apiPixServers: ApiPixServer[] = [];

export function settleApiPix(txid: string): void {
	const server = apiPixServers.find((each) => each.holds(txid));
	if (!server) throw new Error(`no server holds ${txid}`);
	server.settle(txid);
}

/** `options.badCrc`: the BR Codes it answers end with a CRC that does not match. */
export function apiPixServer(
	options: { readonly badCrc?: boolean } = {},
): ApiPixServer {
	const charges = new Map<string, Json>();
	const requests: ApiPixServer["requests"] = [];
	const json = (status: number, body: unknown) =>
		new Response(JSON.stringify(body), {
			status,
			headers: {
				"content-type":
					status >= 400 ? "application/problem+json" : "application/json",
			},
		});
	const problem = () => json(404, clone(notFound));
	const basic = `Basic ${btoa(`${API_PIX_CLIENT.clientId}:${API_PIX_CLIENT.clientSecret}`)}`;

	async function handle(
		input: string,
		init: RequestInit = {},
	): Promise<Response> {
		const url = new URL(input);
		const method = init.method ?? "GET";
		const body = typeof init.body === "string" ? init.body : "";
		const path = url.pathname.replace("/api/v2", "");
		requests.push({ method, path, body });
		const headers = new Headers(init.headers);
		if (path === "/oauth/token") {
			if (headers.get("authorization") !== basic)
				return json(401, { error: "invalid_client" });
			return json(200, clone(tokenAnswer));
		}
		if (headers.get("authorization") !== `Bearer ${tokenAnswer.access_token}`) {
			return json(401, { title: "Não autorizado", status: 401 });
		}
		const parts = path.split("/").filter(Boolean);
		if ((parts[0] === "cob" || parts[0] === "cobv") && parts[1]) {
			const txid = decodeURIComponent(parts[1]);
			if (method === "GET") {
				const charge = charges.get(txid);
				return charge && charge.kind === parts[0]
					? json(200, answerOf(charge))
					: problem();
			}
			const request = JSON.parse(body) as Json;
			const charge = clone(cobAnswer) as Json;
			const brCode = brCodeOf({
				url: `pix.psp.example/qr/v2/${txid}`,
				merchantName: "LOJA EXEMPLO",
				merchantCity: "SAO PAULO",
			});
			Object.assign(charge, {
				kind: parts[0],
				txid,
				calendario:
					parts[0] === "cob"
						? {
								criacao: new Date().toISOString(),
								expiracao: (request.calendario as Json).expiracao,
							}
						: {
								criacao: new Date().toISOString(),
								...(request.calendario as Json),
							},
				valor: request.valor,
				chave: request.chave,
				...(request.devedor ? { devedor: request.devedor } : {}),
				location: `pix.psp.example/qr/v2/${txid}`,
				pixCopiaECola: options.badCrc ? `${brCode.slice(0, -4)}0000` : brCode,
			});
			charges.set(txid, charge);
			return json(201, answerOf(charge));
		}
		if (
			parts[0] === "pix" &&
			parts[2] === "devolucao" &&
			parts[3] &&
			method === "PUT"
		) {
			const e2e = decodeURIComponent(parts[1] as string);
			const charge = [...charges.values()].find((each) =>
				((each.pix as Json[] | undefined) ?? []).some(
					(item) => item.endToEndId === e2e,
				),
			);
			if (!charge) return problem();
			const item = (charge.pix as Json[]).find(
				(each) => each.endToEndId === e2e,
			) as Json;
			const devolucao = clone(devolucaoAnswer) as Json;
			Object.assign(devolucao, {
				id: parts[3],
				rtrId: `D00000000${Date.now()}`.slice(0, 32),
				valor: (JSON.parse(body) as Json).valor,
				status: "DEVOLVIDO",
			});
			item.devolucoes = [...((item.devolucoes as Json[]) ?? []), devolucao];
			return json(201, devolucao);
		}
		return problem();
	}

	const server: ApiPixServer = {
		fetch: handle,
		requests,
		holds: (txid) => charges.has(txid),
		settle(txid) {
			const charge = charges.get(txid);
			if (!charge) throw new Error(`no charge ${txid}`);
			charge.status = "CONCLUIDA";
			charge.pix = [
				{
					endToEndId: `E12345678202612101200${String(++sequence).padStart(11, "0")}`,
					txid,
					valor: (charge.valor as Json).original,
					horario: new Date().toISOString(),
				},
			];
		},
	};
	apiPixServers.push(server);
	return server;
}

/** A charge as the API answers it, without the server's own bookkeeping. */
function answerOf(charge: Json): Json {
	const { kind: _, ...answer } = charge;
	return answer;
}

/** The webhook body of the specification for a normalized `paid` event. */
export function apiPixWebhookBodyOf(event: PaymentEvent): string {
	if (event.type !== "paid") throw new Error(`no fixture for ${event.type}`);
	return JSON.stringify({
		pix: [
			{
				endToEndId: event.endToEndId ?? "E12345678202612101200abcdefghijk",
				txid: event.paymentId,
				valor: (event.amount.amount / 100).toFixed(2),
				horario: new Date().toISOString(),
			},
		],
	});
}

/** A webhook request signed with HMAC-SHA256 in `x-webhook-signature`, as a provider or proxy may add. */
export function apiPixWebhookOf(
	body: string,
	secret = API_PIX_WEBHOOK_SECRET,
): PaymentWebhookRequest {
	const signature = createHmac("sha256", secret).update(body).digest("hex");
	return {
		header: (name) =>
			name.toLowerCase() === "x-webhook-signature" ? signature : undefined,
		body: new TextEncoder().encode(body),
	};
}

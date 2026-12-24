import { type AnyParsable, blueprintOf, propertyOf } from "@afora/core";
import { Type } from "typebox";
import { isCardReturnUrl } from "./checks";
import {
	InvalidPaymentDeclaration,
	InvalidPaymentRequest,
	InvalidPaymentResponse,
} from "./exceptions";
import { END_TO_END_ID, REFUND_ID, readBrCode, TXID } from "./pix";
import type { PaymentMethod, PaymentMethodChecks } from "./types";

/** What {@link paymentMethodOf} takes. */
export interface PaymentMethodSettings<
	Name extends string,
	Input extends AnyParsable,
	Instructions extends AnyParsable,
> {
	readonly name: Name;
	readonly input: Input;
	readonly instructions: Instructions;
	readonly currencies?: readonly string[];
	readonly capture?: boolean;
	readonly check?: PaymentMethodChecks;
}

const NAME = /^[a-z][a-zA-Z0-9-]*$/;

const isParsable = (value: unknown): value is AnyParsable =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as AnyParsable).safeParse === "function";

/**
 * Declares a payment method: its `name`, the blueprint of what a charge of
 * it takes (`input`) and of what the payer receives (`instructions`), the
 * `currencies` it takes, whether it can `capture` later, and `check`s run
 * around every gateway of it. A gateway names the methods it takes; the
 * contract does not change when a method is added.
 *
 * @throws {@link InvalidPaymentDeclaration} for a name that is not a lower
 * camel or kebab identifier, or blueprints that do not parse.
 */
export function paymentMethodOf<
	const Name extends string,
	Input extends AnyParsable,
	Instructions extends AnyParsable,
>(
	settings: PaymentMethodSettings<Name, Input, Instructions>,
): PaymentMethod<Name, Input, Instructions> {
	const fail = (reason: string): never => {
		throw new InvalidPaymentDeclaration({
			source: "paymentMethodOf",
			details: { reason },
		});
	};
	if (typeof settings?.name !== "string" || !NAME.test(settings.name)) {
		fail('The name of a payment method is an identifier such as "card".');
	}
	if (!isParsable(settings.input) || !isParsable(settings.instructions)) {
		fail(
			`The method "${settings.name}" needs blueprints for input and instructions.`,
		);
	}
	for (const currency of settings.currencies ?? []) {
		if (!/^[A-Z]{3}$/.test(currency)) {
			fail(`"${currency}" is not an ISO 4217 code.`);
		}
	}
	return Object.freeze({
		name: settings.name,
		input: settings.input,
		instructions: settings.instructions,
		...(settings.currencies
			? { currencies: Object.freeze([...settings.currencies]) }
			: {}),
		capture: settings.capture ?? false,
		...(settings.check ? { check: settings.check } : {}),
	});
}

const CaptureMode = propertyOf({
	name: "CaptureMode",
	schema: Type.Union([Type.Literal("automatic"), Type.Literal("manual")]),
});

/**
 * Card, paid on a page of the gateway: the input names where the payer
 * returns (`returnUrl`, `cancelUrl`: web addresses, or the scheme of an app,
 * with no username or password) and whether the amount is captured at
 * once (`"automatic"`, by default) or later (`"manual"`); the instructions
 * are the `redirectUrl` to send the payer to.
 */
export const card = paymentMethodOf({
	name: "card",
	input: blueprintOf((ctx) => ({
		returnUrl: ctx.url,
		cancelUrl: ctx.optional.url,
		capture: ctx.optionalOf(CaptureMode),
	})),
	instructions: blueprintOf((ctx) => ({ redirectUrl: ctx.url })),
	capture: true,
	check: {
		intent(intent) {
			const { returnUrl, cancelUrl } = (intent.input ?? {}) as {
				returnUrl?: unknown;
				cancelUrl?: unknown;
			};
			if (
				!isCardReturnUrl(returnUrl) ||
				(cancelUrl !== undefined && !isCardReturnUrl(cancelUrl))
			) {
				throw new InvalidPaymentRequest({
					source: "card",
					details: {
						reason:
							"The returnUrl and the cancelUrl of a card charge are each an absolute URL with no username, password, backslash or control character, and not javascript: or data:.",
					},
				});
			}
		},
	},
});

/** A txid: 26 to 35 letters and digits. */
export const Txid = propertyOf({
	name: "Txid",
	schema: Type.String({ pattern: TXID.source }),
});

/** An end-to-end id of a Pix transaction (32 characters). */
export const EndToEndId = propertyOf({
	name: "EndToEndId",
	schema: Type.String({ pattern: END_TO_END_ID.source }),
});

const DueDate = propertyOf({
	name: "PixDueDate",
	schema: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
});

const TaxId = propertyOf({
	name: "PixTaxId",
	schema: Type.String({ pattern: "^(\\d{11}|\\d{14})$" }),
});

const Expiry = propertyOf({
	name: "PixExpiry",
	schema: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
});

/**
 * Pix, by the specification of the Banco Central do Brasil: BRL only, and no
 * capture. The input may give the `txid` (26 to 35 letters and digits; a
 * new one by default), `expiresIn` seconds for an immediate charge, or a
 * `dueDate` and the `payer` (name and CPF or CNPJ) for a charge with a due
 * date. The instructions are the `txid`, the `brCode` (whose CRC16 is
 * checked before the payer sees it) and `expiresAt` (ISO 8601). A refund
 * (devolução) goes by the `endToEndId` of the payment.
 */
export const pix = paymentMethodOf({
	name: "pix",
	input: blueprintOf((ctx) => ({
		txid: ctx.optionalOf(Txid),
		expiresIn: ctx.optionalOf(Expiry),
		dueDate: ctx.optionalOf(DueDate),
		payer: ctx.optionalOf(
			blueprintOf((inner) => ({ name: inner.string, taxId: TaxId })),
		),
	})),
	instructions: blueprintOf((ctx) => ({
		txid: Txid,
		brCode: ctx.string,
		expiresAt: ctx.string,
	})),
	currencies: ["BRL"],
	capture: false,
	check: {
		intent(intent) {
			const input = (intent.input ?? {}) as {
				dueDate?: string;
				payer?: unknown;
				expiresIn?: number;
			};
			if (input.dueDate !== undefined && input.payer === undefined) {
				throw new InvalidPaymentRequest({
					source: "pix",
					details: {
						reason: "A Pix charge with a due date needs the payer.",
					},
				});
			}
			if (input.dueDate !== undefined && input.expiresIn !== undefined) {
				throw new InvalidPaymentRequest({
					source: "pix",
					details: {
						reason: "Give a Pix charge expiresIn or a dueDate, not both.",
					},
				});
			}
		},
		instructions(instructions, intent) {
			const { brCode } = instructions as { brCode: string };
			const read = readBrCode(brCode);
			if (
				read.amount !== undefined &&
				read.amount.amount !== intent.amount.amount
			) {
				throw new InvalidPaymentResponse({
					source: "pix",
					details: {
						gateway: "pix",
						reason: "The BR Code holds another amount than the charge.",
					},
				});
			}
		},
		refund(payment, refund) {
			if (refund.id !== undefined && !REFUND_ID.test(refund.id)) {
				throw new InvalidPaymentRequest({
					source: "pix",
					details: {
						reason:
							"The id of a Pix refund (devolução) has 1 to 35 letters and digits.",
					},
				});
			}
			if (
				payment.endToEndId === undefined ||
				!END_TO_END_ID.test(payment.endToEndId)
			) {
				throw new InvalidPaymentRequest({
					source: "pix",
					details: {
						reason:
							"A Pix refund goes by the endToEndId of the payment, which it does not have.",
					},
				});
			}
		},
	},
});

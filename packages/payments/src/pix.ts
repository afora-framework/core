import { type MoneyValue, moneyFromDecimal, moneyToDecimal } from "@afora/core";
import { InvalidBrCode } from "./exceptions";

/**
 * The identifier of a Pix charge, as the Pix specification gives it for an
 * immediate charge (`/cob/{txid}`): 26 to 35 letters and digits.
 */
export const TXID = /^[a-zA-Z0-9]{26,35}$/;

/**
 * The end-to-end id of a Pix transaction: `E` (or `D` for a refund), the
 * eight digits of the payer's institution, `yyyyMMddHHmm`, then 11 letters
 * and digits; 32 characters.
 */
export const END_TO_END_ID = /^[ED]\d{8}\d{12}[a-zA-Z0-9]{11}$/;

/** The id of a Pix refund (devolução) the receiver chooses: 1 to 35 letters and digits. */
export const REFUND_ID = /^[a-zA-Z0-9]{1,35}$/;

/** Whether `value` is a txid of an immediate Pix charge (26 to 35 letters and digits). */
export function isTxid(value: unknown): value is string {
	return typeof value === "string" && TXID.test(value);
}

/** Whether `value` is the end-to-end id of a Pix transaction. */
export function isEndToEndId(value: unknown): value is string {
	return typeof value === "string" && END_TO_END_ID.test(value);
}

const ALPHANUMERIC =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** `length` random letters and digits, from Web Crypto. */
export function randomAlphanumeric(length: number): string {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	let text = "";
	for (const byte of bytes) text += ALPHANUMERIC[byte % ALPHANUMERIC.length];
	return text;
}

/** A new txid: 32 random letters and digits. */
export function txidOf(): string {
	return randomAlphanumeric(32);
}

/**
 * The CRC16 of a BR Code: CRC-16/CCITT-FALSE (polynomial `0x1021`, initial
 * value `0xFFFF`) over the UTF-8 bytes of `text`, as four upper-case hex
 * digits.
 */
export function crc16(text: string): string {
	let crc = 0xffff;
	for (const byte of new TextEncoder().encode(text)) {
		crc ^= byte << 8;
		for (let bit = 0; bit < 8; bit++) {
			crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
		}
	}
	return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** One field of an EMV payload: its two-digit id and its value. */
interface Field {
	readonly id: string;
	readonly value: string;
}

function fail(reason: string): never {
	throw new InvalidBrCode({ source: "readBrCode", details: { reason } });
}

/** The fields of an EMV payload, in order; throws on a field that overruns it. */
function fieldsOf(text: string, where: string): Field[] {
	const fields: Field[] = [];
	let at = 0;
	while (at < text.length) {
		const id = text.slice(at, at + 2);
		const size = text.slice(at + 2, at + 4);
		if (!/^\d{2}$/.test(id) || !/^\d{2}$/.test(size)) {
			fail(`${where} has a field without a two-digit id and length at ${at}.`);
		}
		const length = Number(size);
		const value = text.slice(at + 4, at + 4 + length);
		if (value.length !== length) {
			fail(`${where} field ${id} is shorter than its length ${length}.`);
		}
		fields.push({ id, value });
		at += 4 + length;
	}
	return fields;
}

/** What a BR Code says, as {@link readBrCode} reads it. */
export interface BrCode {
	/** `"static"` (`01` absent or `11`): payable more than once; `"dynamic"` (`12`): once. */
	readonly initiation: "static" | "dynamic";
	/** The Pix key of the receiver, in a static BR Code. */
	readonly key?: string;
	/** The location of the charge (without `https://`), in a dynamic BR Code. */
	readonly url?: string;
	/** The amount, when the BR Code sets one; always `"BRL"`. */
	readonly amount?: MoneyValue<"BRL">;
	readonly merchantName: string;
	readonly merchantCity: string;
	/** The reference of field `62`/`05`: a txid, or `"***"` when there is none. */
	readonly txid?: string;
}

const PIX_GUI = "br.gov.bcb.pix";

/** The fields by id; a BR Code that gives one id twice is refused. */
function uniqueOf(
	fields: readonly { readonly id: string; readonly value: string }[],
	where: string,
): Map<string, string> {
	const byId = new Map<string, string>();
	for (const field of fields) {
		if (byId.has(field.id)) fail(`${where} gives the field ${field.id} twice.`);
		byId.set(field.id, field.value);
	}
	return byId;
}

/**
 * Reads a BR Code (the "Pix copia e cola" text of a Pix QR code), as the
 * Pix specification defines it over EMV MPM: the fields in order, the
 * payload format `01`, the Pix merchant account (`26`, with the GUI
 * `br.gov.bcb.pix` and a key or a location), currency `986` (BRL), country
 * `BR`, and the CRC16 of field `63`, which must be last and match.
 *
 * @throws {@link InvalidBrCode} with the reason, for anything else.
 */
export function readBrCode(text: string): BrCode {
	if (typeof text !== "string" || text.length < 8) {
		fail("expected the text of a BR Code.");
	}
	const crcAt = text.length - 8;
	if (text.slice(crcAt, crcAt + 4) !== "6304") {
		fail("the CRC (field 63, length 04) is not the last field.");
	}
	const expected = crc16(text.slice(0, crcAt + 4));
	if (text.slice(crcAt + 4).toUpperCase() !== expected) {
		fail("the CRC16 does not match the payload.");
	}
	const fields = fieldsOf(text.slice(0, crcAt), "The BR Code");
	const byId = uniqueOf(fields, "the BR Code");
	if (byId.has("63")) fail("field 63 (CRC) comes only as the last field.");
	if (fields[0]?.id !== "00" || fields[0].value !== "01") {
		fail("field 00 (payload format) must come first, valued 01.");
	}
	const initiation = byId.get("01");
	if (initiation !== undefined && initiation !== "11" && initiation !== "12") {
		fail("field 01 (point of initiation) must be 11 or 12.");
	}
	const account = byId.get("26");
	if (account === undefined)
		fail("field 26 (Pix merchant account) is missing.");
	const inner = uniqueOf(fieldsOf(account, "Field 26"), "field 26");
	if (inner.get("00")?.toLowerCase() !== PIX_GUI) {
		fail(`field 26 does not carry the GUI ${PIX_GUI}.`);
	}
	const key = inner.get("01");
	const url = inner.get("25");
	if (key === undefined && url === undefined) {
		fail("field 26 has neither a key (01) nor a location (25).");
	}
	if (key !== undefined && url !== undefined) {
		fail("field 26 has both a key (01) and a location (25).");
	}
	if (url !== undefined && initiation !== "12") {
		fail("a location (26/25) makes the BR Code dynamic: field 01 must be 12.");
	}
	if (byId.get("52") === undefined) fail("field 52 (category) is missing.");
	if (byId.get("53") !== "986") fail("field 53 (currency) must be 986, BRL.");
	if (byId.get("58") !== "BR") fail("field 58 (country) must be BR.");
	const merchantName = byId.get("59");
	const merchantCity = byId.get("60");
	if (!merchantName) fail("field 59 (merchant name) is missing.");
	if (!merchantCity) fail("field 60 (merchant city) is missing.");
	const rawAmount = byId.get("54");
	let amount: MoneyValue<"BRL"> | undefined;
	if (rawAmount !== undefined) {
		if (rawAmount.length > 13 || !/^\d+(\.\d{1,2})?$/.test(rawAmount)) {
			fail("field 54 (amount) is not a decimal of BRL of up to 13 characters.");
		}
		try {
			amount = { amount: moneyFromDecimal(rawAmount, "BRL"), currency: "BRL" };
		} catch {
			fail("field 54 (amount) is not an amount of BRL.");
		}
	}
	const additional = byId.get("62");
	const txid =
		additional === undefined
			? undefined
			: uniqueOf(fieldsOf(additional, "Field 62"), "field 62").get("05");
	return {
		initiation: initiation === "12" ? "dynamic" : "static",
		...(key === undefined ? {} : { key }),
		...(url === undefined ? {} : { url }),
		...(amount === undefined ? {} : { amount }),
		merchantName,
		merchantCity,
		...(txid === undefined ? {} : { txid }),
	};
}

/** Whether `text` is a BR Code {@link readBrCode} accepts. */
export function isBrCode(text: unknown): boolean {
	try {
		readBrCode(text as string);
		return true;
	} catch {
		return false;
	}
}

/** What {@link brCodeOf} takes: a key (static) or a location (dynamic). */
export interface BrCodeOptions {
	readonly key?: string;
	readonly url?: string;
	readonly amount?: MoneyValue;
	/** Up to 25 characters. */
	readonly merchantName: string;
	/** Up to 15 characters. */
	readonly merchantCity: string;
	/** Field `62`/`05`; `"***"` by default. */
	readonly txid?: string;
}

const tlv = (id: string, value: string): string => {
	if (value.length > 99) fail(`field ${id} is longer than 99 characters.`);
	return `${id}${String(value.length).padStart(2, "0")}${value}`;
};

/**
 * Writes a BR Code with its CRC16: dynamic (payable once) with `url`, static
 * with `key`. The inverse of {@link readBrCode}.
 *
 * @throws {@link InvalidBrCode} when neither `key` nor `url` is given, the
 * amount is not in BRL, or a name is too long.
 */
export function brCodeOf(options: BrCodeOptions): string {
	const { key, url, amount, merchantName, merchantCity } = options;
	if ((key === undefined) === (url === undefined)) {
		fail("give a key (static) or a url (dynamic), not both.");
	}
	if (amount !== undefined && amount.currency !== "BRL") {
		fail("a BR Code holds an amount in BRL only.");
	}
	if (merchantName.length === 0 || merchantName.length > 25) {
		fail("the merchant name must have 1 to 25 characters.");
	}
	if (merchantCity.length === 0 || merchantCity.length > 15) {
		fail("the merchant city must have 1 to 15 characters.");
	}
	const account =
		tlv("00", PIX_GUI) +
		(key !== undefined ? tlv("01", key) : tlv("25", url as string));
	const body =
		tlv("00", "01") +
		(url !== undefined ? tlv("01", "12") : "") +
		tlv("26", account) +
		tlv("52", "0000") +
		tlv("53", "986") +
		(amount !== undefined
			? tlv("54", moneyToDecimal(amount.amount, "BRL"))
			: "") +
		tlv("58", "BR") +
		tlv("59", merchantName) +
		tlv("60", merchantCity) +
		tlv("62", tlv("05", options.txid ?? "***")) +
		"6304";
	return body + crc16(body);
}

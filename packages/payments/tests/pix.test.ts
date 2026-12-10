import { describe, expect, test } from "bun:test";
import {
	brCodeOf,
	crc16,
	InvalidBrCode,
	InvalidPaymentRequest,
	isEndToEndId,
	isTxid,
	pix,
	readBrCode,
	txidOf,
} from "@afora/payments";
import { memoryGateway } from "@afora/payments/testing";

describe("Pix by the specification", () => {
	test("the CRC16 of a BR Code is CRC-16/CCITT-FALSE (#316)", () => {
		expect(crc16("123456789")).toBe("29B1");
		const example =
			"00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***6304";
		expect(crc16(example)).toBe("1D3D");
	});

	test("a BR Code written is read back, amount included (#316)", () => {
		const code = brCodeOf({
			url: "pix.example/qr/v2/abc",
			amount: { amount: 1990, currency: "BRL" },
			merchantName: "LOJA",
			merchantCity: "SAO PAULO",
		});
		expect(readBrCode(code)).toEqual({
			initiation: "dynamic",
			url: "pix.example/qr/v2/abc",
			amount: { amount: 1990, currency: "BRL" },
			merchantName: "LOJA",
			merchantCity: "SAO PAULO",
			txid: "***",
		});
		expect(() =>
			brCodeOf({
				key: "k",
				amount: { amount: 1, currency: "USD" },
				merchantName: "A",
				merchantCity: "B",
			}),
		).toThrow(InvalidBrCode);
	});

	test("txid has 26 to 35 letters and digits; an end-to-end id has 32 characters (#316)", () => {
		expect(isTxid("a".repeat(25))).toBe(false);
		expect(isTxid("a".repeat(26))).toBe(true);
		expect(isTxid("a".repeat(35))).toBe(true);
		expect(isTxid("a".repeat(36))).toBe(false);
		expect(isTxid(`${"a".repeat(25)}-`)).toBe(false);
		expect(isTxid(txidOf())).toBe(true);
		expect(isEndToEndId("E12345678202612101200abcdefghijk")).toBe(true);
		expect(isEndToEndId("E1234567820261210120abcdefghijk")).toBe(false);
	});

	test("the pix method takes BRL only, has no capture, and refuses a txid out of the spec (#316)", async () => {
		expect(pix.currencies).toEqual(["BRL"]);
		expect(pix.capture).toBe(false);
		const gateway = memoryGateway();
		await expect(
			gateway.charge({
				method: "pix",
				amount: { amount: 100, currency: "BRL" },
				input: { txid: "short" },
			}),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
		await expect(
			gateway.charge({
				method: "pix",
				amount: { amount: 100, currency: "BRL" },
				input: { dueDate: "2026-12-31" },
			}),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
		expect(gateway.calls()).toEqual([]);
	});

	test("a Pix refund goes by the endToEndId of the payment (#316)", async () => {
		const gateway = memoryGateway();
		const charge = await gateway.charge({
			method: "pix",
			amount: { amount: 100, currency: "BRL" },
		});
		await expect(
			gateway.refund({ ...charge, status: "paid", captured: charge.amount }),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
	});

	test("a BR Code that gives a field id twice is refused, at the top, in 26 and in 62 (#316)", () => {
		const field = (id: string, value: string) =>
			`${id}${String(value.length).padStart(2, "0")}${value}`;
		const signed = (payload: string) =>
			`${payload}6304${crc16(`${payload}6304`)}`;
		const codeOf = ({
			account = field("00", "br.gov.bcb.pix") + field("01", "key-a"),
			additional = field("05", "***"),
			extra = "",
		} = {}) =>
			signed(
				field("00", "01") +
					field("26", account) +
					field("52", "0000") +
					field("53", "986") +
					extra +
					field("58", "BR") +
					field("59", "LOJA") +
					field("60", "SAO PAULO") +
					field("62", additional),
			);
		expect(readBrCode(codeOf()).key).toBe("key-a");
		// The amount twice, at the top level.
		expect(() =>
			readBrCode(codeOf({ extra: field("54", "1.00") + field("54", "9.00") })),
		).toThrow(InvalidBrCode);
		// The key twice, inside the merchant account.
		expect(() =>
			readBrCode(
				codeOf({
					account:
						field("00", "br.gov.bcb.pix") +
						field("01", "key-a") +
						field("01", "key-b"),
				}),
			),
		).toThrow(InvalidBrCode);
		// The txid twice, inside the additional data.
		expect(() =>
			readBrCode(
				codeOf({
					additional:
						field("05", "aaaaaaaaaaaaaaaaaaaaaaaaaa") + field("05", "***"),
				}),
			),
		).toThrow(InvalidBrCode);
	});

	test("an amount too large for field 54 throws InvalidBrCode (#316)", () => {
		const field = (id: string, value: string) =>
			`${id}${String(value.length).padStart(2, "0")}${value}`;
		for (const amount of ["99999999999999999999.99", "9999999999999.99"]) {
			const payload =
				field("00", "01") +
				field("26", field("00", "br.gov.bcb.pix") + field("01", "key-a")) +
				field("52", "0000") +
				field("53", "986") +
				field("54", amount) +
				field("58", "BR") +
				field("59", "LOJA") +
				field("60", "SAO PAULO") +
				field("62", field("05", "***"));
			const code = `${payload}6304${crc16(`${payload}6304`)}`;
			expect(() => readBrCode(code)).toThrow(InvalidBrCode);
		}
	});

	test("field 63 comes only last, and a location needs a dynamic BR Code (#316)", () => {
		const field = (id: string, value: string) =>
			`${id}${String(value.length).padStart(2, "0")}${value}`;
		const signed = (payload: string) =>
			`${payload}6304${crc16(`${payload}6304`)}`;
		const gui = field("00", "br.gov.bcb.pix");
		const tail =
			field("52", "0000") +
			field("53", "986") +
			field("58", "BR") +
			field("59", "LOJA") +
			field("60", "SAO PAULO");
		const location = field("26", gui + field("25", "pix.example/qr/1"));
		// A dynamic BR Code: 01 is 12.
		expect(
			readBrCode(
				signed(field("00", "01") + field("01", "12") + location + tail),
			).initiation,
		).toBe("dynamic");
		// A location with 01 absent or 11 is refused.
		for (const initiation of ["", field("01", "11")]) {
			expect(() =>
				readBrCode(signed(field("00", "01") + initiation + location + tail)),
			).toThrow(InvalidBrCode);
		}
		// A key and a location together are refused.
		expect(() =>
			readBrCode(
				signed(
					field("00", "01") +
						field("01", "12") +
						field("26", gui + field("01", "k") + field("25", "pix.example/q")) +
						tail,
				),
			),
		).toThrow(InvalidBrCode);
		// Field 63 inside the body is refused, even with a good final CRC.
		expect(() =>
			readBrCode(
				signed(
					field("00", "01") +
						field("26", gui + field("01", "key-a")) +
						field("63", "ABCD") +
						tail,
				),
			),
		).toThrow(InvalidBrCode);
	});
});

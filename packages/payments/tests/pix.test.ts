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
});

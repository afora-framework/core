import { describe, expect, test } from "bun:test";
import {
	presignedUrlOf,
	sha256Hex,
	signatureOf,
	uriEncode,
} from "../src/std/sigv4";

// The public test vectors of AWS Signature Version 4: the generic suite
// (aws-sig-v4-test-suite: credentials AKIDEXAMPLE, service "service",
// 2015-08-30T12:36:00Z) and the S3 examples of "Authenticating Requests:
// Using the Authorization Header" and "Query Parameters" (credentials
// AKIAIOSFODNN7EXAMPLE, examplebucket, 2013-05-24T00:00:00Z). The expected
// signatures are copied from the AWS documentation.

const suite = {
	region: "us-east-1",
	service: "service",
	date: new Date("2015-08-30T12:36:00Z"),
	credentials: {
		accessKeyId: "AKIDEXAMPLE",
		secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
	},
};
const s3 = {
	region: "us-east-1",
	service: "s3",
	date: new Date("2013-05-24T00:00:00Z"),
	credentials: {
		accessKeyId: "AKIAIOSFODNN7EXAMPLE",
		secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
	},
};
const EMPTY =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("SigV4 against the AWS test vectors", () => {
	test("get-vanilla (#331)", async () => {
		const signed = await signatureOf({
			...suite,
			method: "GET",
			url: new URL("https://example.amazonaws.com/"),
			headers: { "X-Amz-Date": "20150830T123600Z" },
			payloadHash: EMPTY,
		});
		expect(signed.canonicalRequest).toBe(
			`GET\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\n${EMPTY}`,
		);
		expect(signed.stringToSign).toBe(
			"AWS4-HMAC-SHA256\n20150830T123600Z\n20150830/us-east-1/service/aws4_request\nbb579772317eb040ac9ed261061d46c1f17a8133879d6129b6e1c25292927e63",
		);
		expect(signed.signature).toBe(
			"5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
		);
	});

	test("post-vanilla (#331)", async () => {
		const signed = await signatureOf({
			...suite,
			method: "POST",
			url: new URL("https://example.amazonaws.com/"),
			headers: { "X-Amz-Date": "20150830T123600Z" },
			payloadHash: EMPTY,
		});
		expect(signed.signature).toBe(
			"5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b",
		);
	});

	test("get-vanilla-query-order-key-case (#331)", async () => {
		const signed = await signatureOf({
			...suite,
			method: "GET",
			url: new URL(
				"https://example.amazonaws.com/?Param2=value2&Param1=value1",
			),
			headers: { "X-Amz-Date": "20150830T123600Z" },
			payloadHash: EMPTY,
		});
		expect(signed.signature).toBe(
			"b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500",
		);
	});

	test("S3: GET Object with a Range header (#331)", async () => {
		const signed = await signatureOf({
			...s3,
			method: "GET",
			url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
			headers: {
				Range: "bytes=0-9",
				"x-amz-content-sha256": EMPTY,
				"x-amz-date": "20130524T000000Z",
			},
			payloadHash: EMPTY,
		});
		expect(signed.signedHeaders).toBe(
			"host;range;x-amz-content-sha256;x-amz-date",
		);
		expect(signed.signature).toBe(
			"f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
		);
	});

	test("S3: PUT Object, the key encoded once (`$` as %24) (#331)", async () => {
		const payloadHash = await sha256Hex("Welcome to Amazon S3.");
		expect(payloadHash).toBe(
			"44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
		);
		const signed = await signatureOf({
			...s3,
			method: "PUT",
			url: new URL(
				`https://examplebucket.s3.amazonaws.com/${uriEncode("test$file.text", true)}`,
			),
			headers: {
				Date: "Fri, 24 May 2013 00:00:00 GMT",
				"x-amz-date": "20130524T000000Z",
				"x-amz-storage-class": "REDUCED_REDUNDANCY",
				"x-amz-content-sha256": payloadHash,
			},
			payloadHash,
		});
		expect(signed.signature).toBe(
			"98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
		);
	});

	test("S3: GET Bucket lifecycle, a query parameter without a value (#331)", async () => {
		const signed = await signatureOf({
			...s3,
			method: "GET",
			url: new URL("https://examplebucket.s3.amazonaws.com/?lifecycle"),
			headers: {
				"x-amz-content-sha256": EMPTY,
				"x-amz-date": "20130524T000000Z",
			},
			payloadHash: EMPTY,
		});
		expect(signed.signature).toBe(
			"fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543",
		);
	});

	test("S3: GET Bucket (list objects), query parameters sorted (#331)", async () => {
		const signed = await signatureOf({
			...s3,
			method: "GET",
			url: new URL(
				"https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J",
			),
			headers: {
				"x-amz-content-sha256": EMPTY,
				"x-amz-date": "20130524T000000Z",
			},
			payloadHash: EMPTY,
		});
		expect(signed.signature).toBe(
			"34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
		);
	});

	test("S3: a presigned URL valid for 86400 seconds (#331)", async () => {
		expect(
			await presignedUrlOf({
				...s3,
				method: "GET",
				url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
				expiresIn: 86400,
			}),
		).toBe(
			"https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
		);
	});

	test("a presigned URL that signs only host is the one made before headers could be signed (#487)", async () => {
		// Made by the signer of 27.2.0-beta.5, with a session token.
		const before =
			"https://uploads.s3.eu-west-1.amazonaws.com/a/b.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Feu-west-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=900&X-Amz-Security-Token=token%2Fwith%2Bsigns%3D&X-Amz-SignedHeaders=host&X-Amz-Signature=f7b550998aba0737fb9aca0f8541fc3379223d358365d2daec1606525cfbe834";
		const settings = {
			...s3,
			credentials: { ...s3.credentials, sessionToken: "token/with+signs=" },
			region: "eu-west-1",
			method: "GET",
			url: new URL("https://uploads.s3.eu-west-1.amazonaws.com/a/b.txt"),
			expiresIn: 900,
		};
		expect(await presignedUrlOf(settings)).toBe(before);
		expect(await presignedUrlOf({ ...settings, headers: {} })).toBe(before);
	});

	test("a presigned URL signs the headers given, in lower case and sorted (#487)", async () => {
		const settings = {
			...s3,
			method: "PUT",
			url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
			expiresIn: 60,
		};
		const sign = (headers: Record<string, string>) =>
			presignedUrlOf({ ...settings, headers });
		const url = await sign({ "If-None-Match": "*", "content-length": "5" });
		expect(new URL(url).searchParams.get("X-Amz-SignedHeaders")).toBe(
			"content-length;host;if-none-match",
		);
		expect(url).not.toBe(
			await sign({ "If-None-Match": "*", "content-length": "6" }),
		);
	});

	test("uriEncode keeps the unreserved characters and encodes the rest in upper-case hex (#331)", () => {
		expect(uriEncode("a-b_c.d~e/f g+h*é", true)).toBe(
			"a-b_c.d~e/f%20g%2Bh%2A%C3%A9",
		);
		expect(uriEncode("a/b")).toBe("a%2Fb");
	});
});

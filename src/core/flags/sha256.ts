/**
 * SHA-256 in plain JavaScript, for the stable percentage of a flag: it must be
 * synchronous and run anywhere, and Web Crypto is neither synchronous nor
 * `node:crypto` there. It protects nothing.
 */

/** The first 32 bits of the fractional parts of the cube roots of the first 64 primes. */
const K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
	0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
	0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
	0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
	0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
	0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
	0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
	0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
	0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotate = (word: number, by: number) =>
	(word >>> by) | (word << (32 - by));

/** The first 32 bits of the SHA-256 of `text` as UTF-8. */
export function sha256Word(text: string): number {
	const bytes = new TextEncoder().encode(text);
	// The text, a 1 bit, zeros and the length in bits, in blocks of 64 bytes.
	const data = new DataView(
		new ArrayBuffer((((bytes.length + 8) >> 6) + 1) << 6),
	);
	new Uint8Array(data.buffer).set(bytes);
	data.setUint8(bytes.length, 0x80);
	data.setUint32(data.byteLength - 4, bytes.length * 8);
	data.setUint32(data.byteLength - 8, Math.floor(bytes.length / 0x20000000));
	const state = new Uint32Array([
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
		0x1f83d9ab, 0x5be0cd19,
	]);
	const w = new Uint32Array(64);
	for (let block = 0; block < data.byteLength; block += 64) {
		for (let t = 0; t < 64; t++) {
			if (t < 16) {
				w[t] = data.getUint32(block + t * 4);
				continue;
			}
			const x = w[t - 15] as number;
			const y = w[t - 2] as number;
			w[t] =
				(w[t - 16] as number) +
				(rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) +
				(w[t - 7] as number) +
				(rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
		}
		let [a, b, c, d, e, f, g, h] = state as unknown as number[] as [
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
		];
		for (let t = 0; t < 64; t++) {
			const first =
				(h +
					(rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) +
					((e & f) ^ (~e & g)) +
					(K[t] as number) +
					(w[t] as number)) |
				0;
			const second =
				((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) +
					((a & b) ^ (a & c) ^ (b & c))) |
				0;
			h = g;
			g = f;
			f = e;
			e = (d + first) | 0;
			d = c;
			c = b;
			b = a;
			a = (first + second) | 0;
		}
		[a, b, c, d, e, f, g, h].forEach((word, index) => {
			state[index] = (state[index] as number) + word;
		});
	}
	return state[0] as number;
}

/**
 * The bucket of `subject` for a flag, from 0 to 9999: a percent rule matches
 * the buckets below `percent * 100`, so raising it keeps those already in.
 */
export function flagBucket(
	flag: string,
	salt: string,
	subject: string,
): number {
	return sha256Word(`afora-flag:1:${flag}:${salt}:${subject}`) % 10_000;
}

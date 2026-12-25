/** The values of a code of six digits. */
const CODES = 1_000_000;
/** The largest multiple of them 32 bits hold: past it, some codes would come up more. */
const FAIR = Math.floor(2 ** 32 / CODES) * CODES;

/** Six random digits of Web Crypto: never the source of `configure({ random })`, which may be seeded. */
export function newCode(): string {
	const [value = FAIR] = crypto.getRandomValues(new Uint32Array(1));
	return value >= FAIR ? newCode() : String(value % CODES).padStart(6, "0");
}

import { Password } from "@afora/core";

/** The `hashPassword` step of Register in afora.json: an argon2 hash of the plain password. */
export async function hashPassword(plain: string): Promise<string> {
	return (await Password.hash(plain)).value;
}

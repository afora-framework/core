import type { PasswordHasher } from "../../core/runtime-scope";

/** The form of an argon2 hash, with the password in it: a real one would take most of the time of the run. */
const readable = (plain: string) =>
	["", "argon2id", "v=19", "m=8,t=1,p=1", "c2FsdHNhbHQ", btoa(plain)]
		.join("$")
		.replaceAll("=" + "=", "")
		.replace(/=$/, "");
export const markingHasher: PasswordHasher = {
	hash: async (plain) => readable(plain),
	verify: async (plain, hash) => hash === readable(plain),
	verifySync: (plain, hash) => hash === readable(plain),
};

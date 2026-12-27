/** The variables that hold what the checks sign tokens and webhooks with. */
const SECRETS = {
	AFORA_GUARANTEES_SECRET: "a-secret-that-only-these-checks-use",
	AFORA_GUARANTEES_WEBHOOK:
		"whsec_YS1zZWNyZXQtdGhhdC1vbmx5LXRoZXNlLWNoZWNrcy11c2U=",
};

/** A secret as the options of afora take one, set on first use. */
export function testSecret(
	name: keyof typeof SECRETS = "AFORA_GUARANTEES_SECRET",
): { readonly env: string } {
	const { process } = globalThis as {
		process?: { env?: Record<string, string | undefined> };
	};
	if (process?.env) process.env[name] ??= SECRETS[name];
	return { env: name };
}

import { totpUriOf } from "../../core/auth/totp";
import { listOf } from "../../core/blueprint/list";
import { optionalOf } from "../../core/blueprint/optional";
import type { BlueprintField } from "../../core/blueprint/types/blueprint.interface";
import { Logger } from "../../core/logger/logger";
import { coerceTextValues } from "../../core/output/coerce";
import { ownInputOf, withSecretKeys } from "../../core/record/mask";
import { RepositoryConcurrencyConflict } from "../../core/repository/exceptions";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import {
	UseCaseEntityNotFound,
	UseCaseInvalidCredentials,
	UseCaseLimitReached,
} from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isPlain } from "../../core/use-case/steps/references";
import type {
	UseCaseCompilation,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import { BooleanProperty, StringProperty } from "../properties/primitives";
import { accountTriesOf, attemptsContextOf } from "./attempts";
import {
	liveOf,
	type RunOptions,
	recordVerifier,
	refuseIdempotent,
	secretAnswer,
	signedInOf,
	tokensOf,
} from "./auth";
import {
	CHANGE_ACTIONS,
	challenged,
	factorOf,
	factorsOf,
	guardDoor,
	isChallenged,
	newRecovery,
	pendingFor,
	START_ACTIONS,
	signedInWith,
	turnedOff,
	turnOn,
	useOf,
	VERIFY_ACTIONS,
	wroteFactor,
} from "./factor-store";
import { postRouteOf, type Row, Secret } from "./sent-link";
import { deviceOf } from "./session-device";
import { sessionsOf } from "./session-store";
import {
	checkOptions,
	contextOf,
	distinct,
	errorOf,
	fields,
	idOf,
	loadSteps,
	metaOf,
	type Options,
	ownerOf,
	type Step,
} from "./shared";
import type {
	LoginVerifyMaker,
	TotpConfirmMaker,
	TotpRecoveryMaker,
	TotpStartMaker,
	TotpStopMaker,
} from "./types";
import { checkCeiling } from "./verify-email";

type Account = Row & { readonly id: string | number };

/** The tries a use case counts: of the password and of the codes, by account. */
interface Tries {
	readonly password: ReturnType<typeof accountTriesOf>;
	/** One count for every use case that takes a code; reached with the password only. */
	readonly code: ReturnType<typeof accountTriesOf>;
}

function triesOf(
	target: UseCaseTargetInfo,
	options: Options,
	name: string,
): Tries {
	const { attempts } = options;
	if (
		!isPlain(attempts) ||
		Object.keys(attempts).some((key) => key !== "max" && key !== "window")
	) {
		return target.unavailable(
			"it needs the option attempts: { max, window }, the tries of a code, which are counted by account: { max: 5, window: { minutes: 15 } }",
		);
	}
	const of = (what: string) =>
		accountTriesOf(target, attempts, name, `${target.entityName}.${what}`);
	const tries = {
		password: of("second-factor-password"),
		code: of("second-factor-code"),
	};
	checkCeiling(target, options, "a code has a million values");
	return tries;
}

const requiredFactors = (
	target: UseCaseTargetInfo,
	options: Options,
	actions: readonly string[],
): AnyRepository =>
	factorsOf(target, options, actions) ??
	target.unavailable(
		"it needs the option factors, a repository of an entity with the secondFactor plugin",
	);

/** What the use cases of an account that is signed in share: whose it is, and the checks before their own work. */
function ofCaller(
	target: UseCaseTargetInfo,
	options: Options,
	{
		verb,
		actions,
		password,
		allowed = [],
	}: {
		readonly verb: string;
		readonly actions: readonly string[];
		readonly password: boolean;
		readonly allowed?: readonly string[];
	},
) {
	checkOptions(target, options, ["factors", "attempts", "owner", ...allowed]);
	refuseIdempotent(
		target,
		options,
		"idempotent stores the answer and a digest of the input, and this one holds secrets",
	);
	const owner = ownerOf(target, options);
	if (owner?.plan.key !== "id") {
		return target.unavailable(
			'it needs the option owner: { key: "id", context }, the context key that holds the id of the caller, whose second factor alone it reaches',
		);
	}
	const factors = requiredFactors(target, options, actions);
	const meta = metaOf(target, options, verb);
	const tries = triesOf(target, options, meta.name as string);
	guardDoor(target, meta.name as string, { factors, challenges: false });
	const notFound = errorOf(target, options, "notFound", UseCaseEntityNotFound);
	const invalid = errorOf(
		target,
		options,
		"invalid",
		UseCaseInvalidCredentials,
	);
	const compiled = (
		input: Readonly<Record<string, BlueprintField>>,
		response: Readonly<Record<string, BlueprintField>>,
		work: Step,
		answer: Row,
	): UseCaseCompilation => ({
		...meta,
		...contextOf(owner),
		postOnly: true,
		route: postRouteOf(target, options, "it takes a code"),
		blueprint: withSecretKeys(
			fields(() => ({
				id: idOf(target),
				...(password ? { currentPassword: StringProperty } : {}),
				...input,
			})),
			[...(password ? ["currentPassword"] : []), "code"],
		),
		response: secretAnswer(
			fields(() => response),
			"done",
		),
		dependencies: {
			repository: target.repository,
			factors,
			logger: Logger,
		},
		errors: distinct(
			notFound,
			invalid,
			UseCaseLimitReached,
			...(verb === "TotpStart" ? [RepositoryConcurrencyConflict] : []),
		),
		steps: [
			...loadSteps(owner, notFound),
			{ run: "liveAccount", fn: liveOf, args: ["$item"], as: "account" },
			{ ensure: "exists", value: "$account", error: notFound },
			...(password
				? [
						{
							run: "countPassword",
							fn: tries.password.take,
							args: ["$account.id"],
							as: "tried",
						},
						{
							invoke: "$account",
							method: "verifyPassword",
							args: ["$input.currentPassword"],
							as: "matches",
						},
						{ ensure: "true", value: "$matches", error: invalid },
						{
							run: "settlePassword",
							fn: tries.password.settle,
							args: ["$tried"],
						},
					]
				: []),
			{ ...work, args: ["$account", "$input.code"], as: "done" },
			{ ensure: "exists", value: "$done", error: invalid },
			{ return: answer },
		],
	});
	/** Uses `code` once, with what `leaves` leaves in the row in the same write; `undefined` for any refusal. */
	const using = async <T>(
		account: Account,
		code: string,
		run: RunOptions,
		leaves: (row: Row) => Promise<{ readonly values: Row; readonly gives: T }>,
	): Promise<T | undefined> => {
		const taken = await tries.code.take(account.id);
		const row = await factorOf(account, run);
		const used = row && (await useOf(target, row, code));
		if (!row || !used) return undefined;
		const { values, gives } = await leaves(row);
		if (!(await wroteFactor(row, { ...used, ...values }, run)))
			return undefined;
		await tries.code.settle(taken, run);
		return gives;
	};
	return { compiled, using, tries, meta };
}

const authenticatable = {
	actions: ["findById"],
	plugins: ["authenticatable"],
};

/** Gives the secret of a second factor, which counts once confirmed. */
export const totpStart = useCasePluginOf<"totpStart", TotpStartMaker>(
	"totpStart",
	{
		description:
			"Gives the caller a new secret of a second factor and its otpauth address, once, for the password: it counts once totpConfirm takes a code. With one on, it takes a code of it too. Experimental.",
		requires: authenticatable,
		compile: (target, options) => {
			const { compiled, tries } = ofCaller(target, options, {
				verb: "TotpStart",
				actions: START_ACTIONS,
				password: true,
				allowed: ["issuer"],
			});
			const { issuer } = options;
			if (
				typeof issuer !== "string" ||
				issuer.trim() === "" ||
				issuer.includes(":")
			) {
				return target.unavailable(
					"it needs the option issuer, the name of the application that the app with the codes shows, without a colon",
				);
			}
			const start = async (
				account: Account,
				code: string | undefined,
				run: RunOptions,
			) => {
				const on = (await factorOf(account, run))?.secret !== undefined;
				// No code is no try: it is refused as a wrong one.
				const taken =
					on && code !== undefined
						? await tries.code.take(account.id)
						: undefined;
				const secret = await pendingFor(target, account, code, run);
				if (secret === undefined) return undefined;
				if (taken) await tries.code.settle(taken, run);
				return {
					secret,
					uri: totpUriOf(issuer, String(account.email), secret),
				};
			};
			return compiled(
				{ code: optionalOf(Secret) },
				{ secret: StringProperty, uri: StringProperty },
				{ run: "startTotp", fn: start },
				{ secret: "$done.secret", uri: "$done.uri" },
			);
		},
	},
);

const RECOVERY = { recoveryCodes: listOf(StringProperty) };

/** Turns a second factor on, with the first code of its secret. */
export const totpConfirm = useCasePluginOf<"totpConfirm", TotpConfirmMaker>(
	"totpConfirm",
	{
		description:
			"Turns on the second factor of totpStart with a first code, and gives ten recovery codes, once. Experimental.",
		requires: authenticatable,
		compile: (target, options) => {
			const { compiled, meta } = ofCaller(target, options, {
				verb: "TotpConfirm",
				actions: CHANGE_ACTIONS,
				password: false,
			});
			// A count of its own: it asks for no password.
			const tries = accountTriesOf(
				target,
				options.attempts as Options,
				meta.name as string,
			);
			const confirm = async (
				account: Account,
				code: string,
				run: RunOptions,
			) => {
				const taken = await tries.take(account.id);
				const recoveryCodes = await turnOn(target, account, code, run);
				if (recoveryCodes) await tries.settle(taken, run);
				return recoveryCodes;
			};
			return compiled(
				{ code: Secret },
				RECOVERY,
				{ run: "confirmTotp", fn: confirm },
				{ recoveryCodes: "$done" },
			);
		},
	},
);

/** Turns a second factor off. */
export const totpStop = useCasePluginOf<"totpStop", TotpStopMaker>("totpStop", {
	description:
		"Turns the second factor off, with the password and a code. Experimental.",
	requires: authenticatable,
	compile: (target, options) => {
		const { compiled, using } = ofCaller(target, options, {
			verb: "TotpStop",
			actions: CHANGE_ACTIONS,
			password: true,
		});
		const stop = (account: Account, code: string, run: RunOptions) =>
			using(account, code, run, async () => ({
				values: await turnedOff(target),
				gives: true,
			}));
		return compiled(
			{ code: Secret },
			{ done: BooleanProperty },
			{ run: "stopTotp", fn: stop },
			{ done: true },
		);
	},
});

/** Gives new recovery codes, in place of all the ones before. */
export const totpRecovery = useCasePluginOf<"totpRecovery", TotpRecoveryMaker>(
	"totpRecovery",
	{
		description:
			"Gives ten new recovery codes in place of the ones before, once, with the password and a code. Experimental.",
		requires: authenticatable,
		compile: (target, options) => {
			const { compiled, using } = ofCaller(target, options, {
				verb: "TotpRecovery",
				actions: CHANGE_ACTIONS,
				password: true,
			});
			const replace = (account: Account, code: string, run: RunOptions) =>
				using(account, code, run, async ({ subject }) => {
					const { codes, digests } = await newRecovery(target, subject);
					return { values: { recovery: digests }, gives: codes };
				});
			return compiled(
				{ code: Secret },
				RECOVERY,
				{ run: "replaceRecovery", fn: replace },
				{ recoveryCodes: "$done" },
			);
		},
	},
);

/** The second step of a sign-in: a challenge and a code give the session. */
export const loginVerify = useCasePluginOf<"loginVerify", LoginVerifyMaker>(
	"loginVerify",
	{
		description:
			"Takes the challenge of login and a code, or a recovery code, and answers as login. Experimental.",
		requires: authenticatable,
		compile: (target, options) => {
			checkOptions(target, options, [
				"as",
				"token",
				"sessions",
				"device",
				"factors",
				"attempts",
			]);
			refuseIdempotent(target, options);
			const meta = metaOf(target, options, "LoginVerify");
			const name = meta.name as string;
			const factors = requiredFactors(target, options, VERIFY_ACTIONS);
			const tries = triesOf(target, options, name).code;
			const sessions = sessionsOf(target, options);
			const tokens = tokensOf(target, options, "LoginVerify", sessions);
			const version = tokens?.version?.key;
			guardDoor(target, name, { factors, version, challenges: true });
			const device = deviceOf(target, options, sessions);
			const signedIn = signedInOf(
				target,
				options,
				tokens,
				sessions,
				device,
				true,
			);
			const invalid = errorOf(
				target,
				options,
				"invalid",
				UseCaseInvalidCredentials,
			);

			/** The account of `challenge`, once it and `code` are used in one write; `undefined` for any refusal. */
			const verify = async (
				challenge: string,
				code: string,
				run: RunOptions,
			): Promise<Row | undefined> => {
				const row = await challenged(target, challenge, run);
				if (!row) return undefined;
				const repository = run.dependencies.repository as {
					findById(id: unknown): Promise<Account | undefined>;
				};
				const { id } = coerceTextValues(target.entity.blueprint, {
					id: row.subject as string,
				});
				const account = liveOf(await repository.findById(id));
				if (!account || !(await isChallenged(row, account, version))) {
					return undefined;
				}
				// Only who gave the password has a challenge, so a stranger
				// spends no try of an account.
				const taken = await tries.take(account.id);
				const used = await useOf(target, row, code);
				if (
					!used ||
					!(await wroteFactor(row, await signedInWith(target, used), run))
				) {
					return undefined;
				}
				await tries.settle(taken, run);
				return account;
			};

			if (tokens) recordVerifier(sessions, target, tokens.verifyRefresh);
			return {
				...meta,
				...attemptsContextOf(device),
				postOnly: true,
				route: postRouteOf(target, options, "it takes a code"),
				blueprint: ownInputOf(
					fields(() => ({ challenge: Secret, code: Secret })),
					["challenge", "code"],
				),
				response: signedIn.response,
				dependencies: {
					repository: target.repository,
					factors,
					...(sessions ? { sessions } : {}),
					logger: Logger,
				},
				errors: distinct(invalid, UseCaseLimitReached),
				steps: [
					{
						run: "verifyFactor",
						fn: verify,
						args: ["$input.challenge", "$input.code"],
						as: "item",
					},
					{ ensure: "exists", value: "$item", error: invalid },
					...signedIn.steps,
				],
			};
		},
	},
);

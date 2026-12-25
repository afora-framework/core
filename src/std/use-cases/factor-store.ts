import { digestOfSecret, isSecret, newSecret } from "../../core/auth/secret";
import { acceptedStep, randomBase32 } from "../../core/auth/totp";
import { currentTime } from "../../core/clock";
import {
	EntitySettings,
	generatesIds,
	isVersionedEntityClass,
} from "../../core/entity/abstract-entity";
import { recordedClassOf } from "../../core/record/name";
import { hasPlugin } from "../../core/record/plugin";
import { isRepository } from "../../core/repository/repository";
import { inspectRepository } from "../../core/repository/state";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import { onceMade } from "../../core/use-case/plugin";
import { useCaseTargetOf } from "../../core/use-case/target";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { idKeyOf } from "../properties/identity";
import { sealOf } from "./account-link";
import type { RunOptions } from "./auth";
import { isConflict, isTaken, type Row, timeOf } from "./sent-link";
import { isNotFound } from "./session-store";
import type { Options } from "./shared";

// The second factor of an account: one versioned row, so that whatever uses a
// code, a recovery code or a challenge is one conditional write.

/** What the option `factors` must declare, by what the use case does with it. */
export const START_ACTIONS = ["findBySubject", "create", "update"];
export const CHANGE_ACTIONS = ["findBySubject", "update"];
export const VERIFY_ACTIONS = ["findByChallenge", "update"];

/** How long the second step of a sign-in may take. */
const CHALLENGE_LIFE = 5 * 60_000;
/** How long a secret waits for its first code. */
const PENDING_LIFE = 15 * 60_000;
const RECOVERY_CODES = 10;
/** 80 bits, which no one guesses: a fast digest is enough. */
const RECOVERY_BYTES = 10;
const RECOVERY = /^[A-Z2-7]{16}$/;
/** How many times a write is tried when another came first, and the most a try waits, in ms, times its number. */
const TRIES = 10;
const WAIT = 10;

/** The row of an account, as the steps change it. */
export interface Factor extends Row {
	readonly secret?: string;
	readonly pending?: string;
	readonly step: number;
	readonly recovery?: readonly string[];
	keep(values: Row): unknown;
}

interface FactorRows {
	findBySubject(subject: string): Promise<Factor | undefined>;
	findByChallenge(challenge: string): Promise<Factor | undefined>;
	create(values: object): Promise<Row>;
	update(row: Factor): Promise<Row>;
}

const rowsIn = ({ dependencies }: RunOptions) =>
	dependencies.factors as FactorRows;

/** The keys the use cases give a row; the entity cannot require another. */
const KEYS = ["subject", "challenge", "step"];

/** The option `factors`, checked: a repository of a versioned entity with the `secondFactor` plugin. */
export function factorsOf(
	target: UseCaseTargetInfo,
	options: Options,
	actions: readonly string[],
): AnyRepository | undefined {
	const given = options.factors;
	if (given === undefined) return undefined;
	const info = isRepository(given) ? inspectRepository(given) : undefined;
	if (!info || !hasPlugin(info.entity, "secondFactor")) {
		return target.unavailable(
			"the option factors must be a repository of an entity with the secondFactor plugin (plugins: (ctx) => [ctx.secondFactor])",
		);
	}
	const missing = actions.filter((action) => !info.actions.includes(action));
	if (missing.length > 0) {
		return target.unavailable(
			`the repository of the option factors lacks the action ${missing.map((action) => `"${action}"`).join(", ")} (it needs ${actions.map((action) => `"${action}"`).join(", ")})`,
		);
	}
	const { [EntitySettings]: settings } = info.entity as unknown as {
		readonly [EntitySettings]?: { readonly expires?: unknown };
	};
	if (info.scope !== undefined || settings?.expires !== undefined) {
		return target.unavailable(
			"the repository of the option factors has a scope, or its entity expires: a row that is not found would sign in without the second factor",
		);
	}
	if (!isVersionedEntityClass(info.entity)) {
		return target.unavailable(
			"the entity of the option factors must be versioned (versioned: true), so that a code is used once",
		);
	}
	const extra = useCaseTargetOf(given as AnyRepository).fields.filter(
		(plan) =>
			!plan.optional &&
			!KEYS.includes(plan.key) &&
			(plan.identity ? plan.key === "id" && !generatesIds(info.entity) : true),
	);
	if (extra.length > 0) {
		return target.unavailable(
			`the entity of the option factors requires ${extra.map((plan) => `"${plan.key}"`).join(", ")}, which nothing gives: make it optional`,
		);
	}
	return given as AnyRepository;
}

/** What each use case that signs in to an entity, or keeps its factors, was declared with. */
interface Declared {
	/** Its name, which others may have too. */
	readonly by: string;
	readonly factors: AnyRepository | undefined;
	/** The key of the token version, of what gives or takes a challenge. */
	readonly version?: string | undefined;
	readonly challenges: boolean;
}
const declared = new WeakMap<object, Declared[]>();
/** The entity whose accounts each entity of factors is for. */
const accounts = new WeakMap<object, object>();

const entityIn = (factors: AnyRepository | undefined) =>
	factors && recordedClassOf(useCaseTargetOf(factors).entity);

/**
 * Records what `by` was declared with, once it is made, and throws `UseCaseUnavailable` when a
 * use case signs in to the entity without the factors another one keeps,
 * whichever is declared first: the second factor would be passed by.
 */
export function guardDoor(
	target: UseCaseTargetInfo,
	by: string,
	given: Omit<Declared, "by">,
): void {
	const entity = recordedClassOf(target.entity);
	const { factors, version, challenges } = given;
	const rows = entityIn(factors);
	for (const { by: other, ...held } of declared.get(entity) ?? []) {
		if (entityIn(held.factors) !== rows) {
			const [open, kept] = factors === undefined ? [by, other] : [other, by];
			target.unavailable(
				`${open} does not take the option factors of ${kept}: give both a repository of the same entity, or ${open} would sign in without the second factor`,
			);
		}
		if (challenges && held.challenges && held.version !== version) {
			target.unavailable(
				`${by} and ${other} must have the same token.versionFrom: a challenge is bound to the token version`,
			);
		}
	}
	// The rows are of the entity, whatever repository reads them.
	if (rows !== undefined && (accounts.get(rows) ?? entity) !== entity) {
		target.unavailable(
			"the entity of the option factors keeps those of another entity of accounts, whose ids may be the same: give them an entity each",
		);
	}
	onceMade(target, () => {
		if (rows !== undefined) accounts.set(rows, entity);
		declared.set(entity, [...(declared.get(entity) ?? []), { by, ...given }]);
	});
}

const subjectOf = (account: Row): string =>
	idKeyOf(account.id as string | number);

/** The row of `account`, `undefined` when it has none. */
export async function factorOf(
	account: Row,
	run: RunOptions,
): Promise<Factor | undefined> {
	const subject = subjectOf(account);
	const row = await rowsIn(run).findBySubject(subject);
	// A store may match without regard to case.
	return row?.subject === subject ? row : undefined;
}

/** Writes `values` in the version of `row` that was read. */
async function write(row: Factor, values: Row, run: RunOptions): Promise<void> {
	row.keep(values);
	await rowsIn(run).update(row);
}

/** Writes `values` in the version of `row` that was read; `false` when another write came first. */
export async function wroteFactor(
	row: Factor,
	values: Row,
	run: RunOptions,
): Promise<boolean> {
	try {
		await write(row, values, run);
		return true;
	} catch (error) {
		if (isConflict(error) || isNotFound(error)) return false;
		throw error;
	}
}

/**
 * Runs `attempt` again, after a short random wait, while another write came
 * first, and then throws what that write is refused with, which an output
 * answers with 409: the caller may try again.
 */
async function insisting<T>(attempt: () => Promise<T>): Promise<T> {
	let first: unknown;
	for (let tries = 1; ; tries++) {
		try {
			return await attempt();
		} catch (error) {
			const again = isConflict(error) || isTaken(error) || isNotFound(error);
			// A row that was taken ends the transaction of some stores, which
			// then refuse any other call: what ended it is what is told.
			if (!again) throw first ?? error;
			if (tries >= TRIES) throw error;
			if (isTaken(error)) first ??= error;
		}
		await new Promise<void>((resolve) =>
			setTimeout(resolve, Math.random() * WAIT * tries),
		);
	}
}

const digestOfChallenge = (target: UseCaseTargetInfo, challenge: string) =>
	digestOfSecret(`second-factor:${target.entityName}`, challenge);

/** What replaces a challenge that was used, or that nothing asked for: the digest of a secret nobody has. */
const noChallenge = async (target: UseCaseTargetInfo): Promise<Row> => ({
	challenge: await digestOfChallenge(target, newSecret()),
	challengeSeal: undefined,
	challengeUntil: undefined,
});

/** What a challenge was given with: the email, the password and the token version of the account. */
const challengeSealOf = async (
	account: Row,
	version: string | undefined,
): Promise<string> =>
	digestOfSecret(
		"challenge-seal",
		JSON.stringify([
			await sealOf(account),
			version === undefined ? null : account[version],
		]),
	);

/** Gives a challenge to `account` in place of the one before; `undefined` when it has no second factor on. */
export async function challengeFor(
	target: UseCaseTargetInfo,
	account: Row,
	version: string | undefined,
	run: RunOptions,
): Promise<string | undefined> {
	return insisting(async () => {
		const row = await factorOf(account, run);
		if (row?.secret === undefined) return undefined;
		const challenge = newSecret();
		const values = {
			challenge: await digestOfChallenge(target, challenge),
			challengeSeal: await challengeSealOf(account, version),
			challengeUntil: new Date(currentTime() + CHALLENGE_LIFE).toISOString(),
		};
		await write(row, values, run);
		return challenge;
	});
}

/** The row `challenge` was given for, while it may be used. */
export async function challenged(
	target: UseCaseTargetInfo,
	challenge: string,
	run: RunOptions,
): Promise<Factor | undefined> {
	if (!isSecret(challenge)) return undefined;
	const digest = await digestOfChallenge(target, challenge);
	const row = await rowsIn(run).findByChallenge(digest);
	return row?.challenge === digest &&
		row.secret !== undefined &&
		row.challengeUntil !== undefined &&
		timeOf(row.challengeUntil) > currentTime()
		? row
		: undefined;
}

/** Whether `account` is the one of `row`, as it was when its challenge was given. */
export const isChallenged = async (
	row: Factor,
	account: Row,
	version: string | undefined,
): Promise<boolean> =>
	row.subject === subjectOf(account) &&
	row.challengeSeal === (await challengeSealOf(account, version));

const digestOfRecovery = (
	target: UseCaseTargetInfo,
	subject: unknown,
	code: string,
) =>
	digestOfSecret(
		`recovery:${JSON.stringify([target.entityName, subject])}`,
		code,
	);

/** What a use of `code` leaves in `row`: the step it was of, or the recovery codes that are left. */
export async function useOf(
	target: UseCaseTargetInfo,
	row: Factor,
	code: string,
): Promise<Row | undefined> {
	const { secret, step, recovery = [], subject } = row;
	if (secret === undefined) return undefined;
	const typed = code.replaceAll(/[\s-]/g, "").toUpperCase();
	if (RECOVERY.test(typed)) {
		const digest = await digestOfRecovery(target, subject, typed);
		return recovery.includes(digest)
			? { recovery: recovery.filter((held) => held !== digest) }
			: undefined;
	}
	const used = await acceptedStep(secret, typed, currentTime(), step);
	return used === undefined ? undefined : { step: used };
}

/** Recovery codes, to show once, with what is stored of them. */
export async function newRecovery(
	target: UseCaseTargetInfo,
	subject: unknown,
): Promise<{ readonly codes: string[]; readonly digests: string[] }> {
	const codes = Array.from({ length: RECOVERY_CODES }, () =>
		randomBase32(RECOVERY_BYTES),
	);
	return {
		codes: codes.map((code) => (code.match(/.{4}/g) as string[]).join("-")),
		digests: await Promise.all(
			codes.map((code) => digestOfRecovery(target, subject, code)),
		),
	};
}

/**
 * Keeps a new secret for `account` until its first code, and gives it. One
 * that is on stays on meanwhile, and `used` is what the code of it leaves;
 * `undefined` when that code was used by another call.
 */
export async function pendingFor(
	target: UseCaseTargetInfo,
	account: Row,
	code: string | undefined,
	run: RunOptions,
): Promise<string | undefined> {
	return insisting(async () => {
		const row = await factorOf(account, run);
		const pending = randomBase32();
		const values = {
			pending,
			pendingSeal: await sealOf(account),
			pendingUntil: new Date(currentTime() + PENDING_LIFE).toISOString(),
		};
		if (!row) {
			await rowsIn(run).create({
				subject: subjectOf(account),
				step: 0,
				...(await noChallenge(target)),
				...values,
			});
			return pending;
		}
		const used =
			row.secret === undefined ? {} : await useOf(target, row, code ?? "");
		if (!used) return undefined;
		await write(row, { ...values, ...used }, run);
		return pending;
	});
}

const NOT_PENDING = {
	pending: undefined,
	pendingSeal: undefined,
	pendingUntil: undefined,
};

/** Turns on the secret that waits for `code`, and gives new recovery codes; `undefined` for any refusal. */
export async function turnOn(
	target: UseCaseTargetInfo,
	account: Row,
	code: string,
	run: RunOptions,
): Promise<string[] | undefined> {
	const row = await factorOf(account, run);
	if (
		row?.pending === undefined ||
		row.pendingUntil === undefined ||
		timeOf(row.pendingUntil) <= currentTime() ||
		// The password that asked for it is not the one of the account now.
		row.pendingSeal !== (await sealOf(account))
	) {
		return undefined;
	}
	const typed = code.replaceAll(/\s/g, "");
	const step = await acceptedStep(row.pending, typed, currentTime(), 0);
	if (step === undefined) return undefined;
	const { codes, digests } = await newRecovery(target, row.subject);
	const values = {
		secret: row.pending,
		step,
		recovery: digests,
		confirmedAt: new Date(currentTime()).toISOString(),
		...NOT_PENDING,
		...(await noChallenge(target)),
	};
	return (await wroteFactor(row, values, run)) ? codes : undefined;
}

/** What turning a second factor off leaves in its row. */
export const turnedOff = async (target: UseCaseTargetInfo): Promise<Row> => ({
	secret: undefined,
	recovery: undefined,
	confirmedAt: undefined,
	...NOT_PENDING,
	...(await noChallenge(target)),
});

/** What a sign-in that used a challenge leaves in its row, with what its code leaves. */
export const signedInWith = async (
	target: UseCaseTargetInfo,
	used: Row,
): Promise<Row> => ({ ...used, ...(await noChallenge(target)) });

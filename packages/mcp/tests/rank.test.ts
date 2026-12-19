import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cardIndexOf, rankCards, wordsOf } from "../src/rank";
import { pagesWithCards, ROOT } from "./cards-support";

const index = cardIndexOf(pagesWithCards().map(({ card }) => card));
const idsOf = (need: string, known?: ReadonlySet<string>) =>
	rankCards(index, need, known).map(({ item }) => item.id);

/**
 * What agents searched for in the recorded runs of 2026-12-15, and the card
 * that answers it; `undefined` for a search no card is about.
 */
const SEARCHES: Readonly<
	Record<string, string | readonly string[] | undefined>
> = {
	symbol: "password-field",
	PlainPassword: "password-field",
	plainPassword: "password-field",
	uppercase: "password-field",
	lowercase: "password-field",
	"lowercase letter": "password-field",
	"strong password": "password-field",
	"password strong": "password-field",
	"weak password": "password-field",
	password: "password-field",
	Password: "password-field",
	"password rules": "password-field",
	"Password rules": "password-field",
	"password policy": "password-field",
	"Password property": "password-field",
	"128 characters": "password-field",
	"128": "password-field",
	"7 to 128": "password-field",
	hasher: "password-field",
	hono: "hono-sink-options",
	"@afora/hono": "hono-sink-options",
	"sink hono": "hono-sink-options",
	"hono sink": "hono-sink-options",
	"hono statuses": "statuses-default",
	UseCaseEntityConflict: "statuses-default",
	authenticatable: "register-login-token",
	login: "register-login-token",
	"login with a password that": "register-login-token",
	InvalidCredentials: "register-login-token",
	sessions: "register-login-token",
	"tokens and sessions": "register-login-token",
	"Tokens and sessions": "register-login-token",
	"sessions token secret login": "register-login-token",
	// What checks a token and what makes one: the word alone asks for either.
	token: ["jwt-auth-on-sink", "register-login-token"],
	"token.subject": "register-login-token",
	"token.expiresIn": "register-login-token",
	"token.versionFrom": "register-login-token",
	jwt: "jwt-auth-on-sink",
	subject: "owner-check",
	owner: "owner-check",
	count: "count-guard",
	".count": "count-guard",
	"count(": "count-guard",
	"tickets.count": "count-guard",
	"sold out": "count-guard",
	SoldOut: "count-guard",
	"findMany count query where": "count-guard",
	findManyBy: "unique-keys",
	slug: "unique-keys",
	Slug: "unique-keys",
	"where: {": "list-by-key",
	slugify: undefined,
	slugif: undefined,
	takesTokenKeys: undefined,
	PropertyInput: undefined,
	"UUID version": undefined,
	'"find": "': undefined,
};

/** The words of the declarations of a project, which the tool passes with a need. */
const PROJECT = new Set(
	wordsOf("User Organizer Event Ticket Order Author Post Comment"),
);

function recordedSearches(): Map<string, number> {
	const runs = join(ROOT, "examples/agent-built/runs");
	const found = new Map<string, number>();
	for (const path of new Bun.Glob("2026-12-15*/tool-calls.json").scanSync(
		runs,
	)) {
		const calls = JSON.parse(readFileSync(join(runs, path), "utf8")) as {
			tool: string;
			arguments?: { search?: string };
		}[];
		for (const { tool, arguments: args } of calls) {
			if (tool !== "afora_docs" || args?.search === undefined) continue;
			found.set(args.search, (found.get(args.search) ?? 0) + 1);
		}
	}
	return found;
}

describe("ranking the cards (#465)", () => {
	test("every search of the recorded runs is judged (#465)", () => {
		expect([...recordedSearches().keys()].sort()).toEqual(
			Object.keys(SEARCHES).sort(),
		);
	});

	test("the searches of the recorded runs get the right card first, or none (#465)", () => {
		const wrong = Object.entries(SEARCHES).flatMap(([search, card]) => {
			const [first] = idsOf(search);
			return [card].flat().includes(first) ? [] : [{ search, card, first }];
		});
		expect(wrong).toEqual([]);
	});

	test("a need in a sentence gets its card (#465)", () => {
		const wrong = Object.entries({
			"only the organizer can see their own event": "owner-check",
			"let a user read only their own orders": "owner-check",
			"stop selling tickets when the event is full": "count-guard",
			"limit the number of seats": "count-guard",
			"avoid a race between two buyers": "count-transaction",
			"run a use case in a transaction": "count-transaction",
			"users sign up and log in": "register-login-token",
			"change my password": "change-password",
			"protect the api with a bearer token": "jwt-auth-on-sink",
			"which routes are public": "access-levels",
			"require a scope": "access-levels",
			"answer 409 instead of 422": "statuses-default",
			"declare my own exception": "declare-business-error",
			"a status field with a few values": "enum-field",
			"an optional field": "optional-list-fields",
			"a list of tags": "optional-list-fields",
			"capacity must be at least 1": "bounded-property",
			"restore a deleted post": "soft-delete",
			"soft delete": "soft-delete",
			"infinite scroll": "cursor-pagination",
			"list the posts of an author with pagination": "list-by-key",
			"slug unique per tenant": "tenant-uniqueness",
			"email already taken": "unique-keys",
			"hide a secret key from the response": "sensitive-keys",
			"store the data in postgres": "provider-setup",
			"use drizzle": "provider-setup",
			"publish an event when a post is created": "domain-events",
			"a comment belongs to a post": "relations",
			"which keys can be updated": "update-change-keys",
			"set the status on create, not from the input": "create-fixed-values",
			"path parameter in the route": "route-path-status",
			"restrict delete to admins": "access-levels",
			"401 unauthorized": "access-levels",
			"return 201 on create": "route-path-status",
			"minimum length of a string": "bounded-property",
			"rollback if the second write fails": "count-transaction",
			"jwt expiration": "jwt-auth-on-sink",
		}).flatMap(([need, card]) => {
			const [first] = idsOf(need, PROJECT);
			return first === card ? [] : [{ need, card, first }];
		});
		expect(wrong).toEqual([]);
	});

	test("a need no card is about gets none (#465)", () => {
		const given = [
			"send an email when the payment fails",
			"send email",
			"email sending",
			"reset password by email",
			"translate error messages",
			"database migration",
			"full text search",
			"id as integer",
			"stripe webhook",
			"websocket",
			"graphql",
			"upload a file",
			"cron job",
			"dark mode",
			"translate messages",
			"money",
			"deploy to lambda",
			"the",
			"???",
			"",
		].flatMap((need) => idsOf(need, PROJECT).map((id) => ({ need, id })));
		expect(given).toEqual([]);
	});

	test("at most two cards, the same ones each time (#465)", () => {
		for (const need of [...Object.keys(SEARCHES), "password token owner"]) {
			expect(idsOf(need).length).toBeLessThanOrEqual(2);
			expect(idsOf(need)).toEqual(idsOf(need));
		}
	});

	test("a word that names a declaration of the project does not hide a need (#465)", () => {
		const need = "restore concert hall bookings";
		expect(idsOf(need)).toEqual([]);
		expect(idsOf(need, new Set(wordsOf("Concert Hall Bookings")))).toEqual([
			"soft-delete",
		]);
	});
});

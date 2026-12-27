import { afterAll, describe, expect, test } from "bun:test";
import { blueprintOf, entityOf, StdRecordPlugins } from "@afora/core";
import { generate, type Spec, validateSpec } from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

type Steps = readonly unknown[];

const DONE = { return: {} };
const MEMBER: Steps = [
	{ find: "members.findById", args: ["$input.id"], as: "m" },
	{ ensure: "exists", value: "$m", error: "Missing" },
];
const child = (values: object): Steps => [
	...MEMBER,
	{
		create: "notes",
		value: { text: "a", teamId: "$input.id", num: 1, done: true, ...values },
	},
	DONE,
];
const found = (step: object): Steps => [...MEMBER, step, DONE];

/** A use case of each of `cases`, over teams, who is in them and what they hold. */
const site = (cases: Readonly<Record<string, Steps>>): Spec =>
	({
		version: 1,
		name: "site",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Team: { fields: { title: "string" }, change: ["title"] },
			Person: { fields: { email: "email" }, unique: ["email"] },
			Member: { fields: {}, plugins: ["teamMember"] },
			Invite: { fields: {}, plugins: ["teamInvitation"] },
			Doc: { fields: { title: "string" }, plugins: ["ownable"] },
			Num: {
				fields: { hits: "integer" },
				id: "serial",
				change: ["hits"],
			},
			Post: { fields: { author: "Person" } },
			Note: {
				fields: {
					text: "string",
					teamId: "id",
					num: "integer",
					done: "boolean",
					kind: { enum: ["a", "b"], optional: true },
				},
			},
		},
		repositories: {
			Teams: {
				entity: "Team",
				actions: ["findById", "findMany", "create", "delete", "patch"],
			},
			People: { entity: "Person", actions: ["findById"] },
			Members: { entity: "Member", actions: ["findById", "create"] },
			Invites: { entity: "Invite", actions: ["create"] },
			Docs: { entity: "Doc", actions: ["findById"] },
			Nums: { entity: "Num", actions: ["findById", "increment"] },
			Posts: {
				entity: "Post",
				relations: ["People"],
				actions: ["findMany", "findManyByAuthor"],
			},
			Notes: { entity: "Note", actions: ["create", "findMany"] },
		},
		exceptions: { Missing: { layer: "use-case", message: "Missing." } },
		useCases: {
			Ask: {
				input: { fields: { teamId: "string" } },
				response: { fields: {} },
				implementation: { steps: [DONE] },
			},
			...Object.fromEntries(
				Object.entries(cases).map(([name, steps]) => [
					name,
					{
						input: {
							fields: { id: "string", email: "email", yes: "boolean" },
						},
						response: { fields: { teamId: "string?" } },
						errors: ["Missing"],
						dependencies: {
							teams: "Teams",
							people: "People",
							members: "Members",
							invites: "Invites",
							docs: "Docs",
							nums: "Nums",
							posts: "Posts",
							notes: "Notes",
							ask: "Ask",
						},
						implementation: { steps },
					},
				]),
			),
		},
	}) as unknown as Spec;

const member = { teamId: "$input.id", memberId: "$input.id", role: "reader" };
const invite = {
	teamId: "$input.id",
	email: "$input.email",
	role: "reader",
	invitedBy: "$input.id",
	expiresAt: "$now",
};

/** What `check` takes, which compiles. */
const RIGHT: Readonly<Record<string, Steps>> = {
	CreateMember: [{ create: "members", value: member }, DONE],
	BuildMember: [
		{ build: "Member", values: member, as: "b" },
		{ create: "members", value: "$b" },
		DONE,
	],
	CreateInvite: [{ create: "invites", value: invite }, DONE],
	SameIds: found({
		create: "members",
		value: { teamId: "$m.teamId", memberId: "$m.memberId", role: "reader" },
	}),
	FindTeam: found({ find: "teams.findById", args: ["$m.teamId"], as: "t" }),
	FindSerial: found({ find: "nums.findById", args: ["$m.teamId"], as: "t" }),
	FindOwner: [
		{ find: "docs.findById", args: ["$input.id"], as: "d" },
		{ ensure: "exists", value: "$d", error: "Missing" },
		{ find: "people.findById", args: ["$d.ownerId"], as: "p" },
		DONE,
	],
	WhereId: found({
		find: "teams.findMany",
		args: [{ where: { id: "$m.teamId" } }],
		as: "t",
	}),
	WhereIn: found({
		find: "teams.findMany",
		args: [{ where: { id: { in: ["$m.teamId"] } } }],
		as: "t",
	}),
	WhereAuthor: found({
		find: "posts.findMany",
		args: [{ where: { author: "$m.memberId" } }],
		as: "t",
	}),
	ByAuthor: found({
		find: "posts.findManyByAuthor",
		args: ["$m.memberId"],
		as: "t",
	}),
	DeleteTeam: found({ delete: "teams", value: "$m.teamId" }),
	PatchTeam: found({ patch: "teams", id: "$m.teamId", set: { title: "a" } }),
	Increment: found({ increment: "nums", id: "$m.teamId", by: { hits: 1 } }),
	CreateChild: child({ teamId: "$m.teamId" }),
	CallOther: found({ call: "ask", input: { teamId: "$m.teamId" } }),
	ReturnId: [...MEMBER, { return: { teamId: "$m.teamId" } }],
	ConcatId: child({ text: { expr: { concat: ["team-", "$m.teamId"] } } }),
};

/** What `check` refuses, with where and why; TypeScript refuses each too. */
const WRONG: Readonly<Record<string, readonly [Steps, string, string]>> = {
	NoRole: [
		[{ create: "members", value: { ...member, role: undefined } }, DONE].map(
			(step) => JSON.parse(JSON.stringify(step)),
		),
		"0/value",
		'it has no "role"',
	],
	FlagForId: [
		[{ create: "members", value: { ...member, teamId: "$input.yes" } }, DONE],
		"0/value/teamId",
		"an id, text or number is taken",
	],
	IdForFlag: [
		child({ done: "$m.teamId" }),
		"2/value/done",
		"it is an id, text or number, and boolean is taken",
	],
	IdForEnum: [
		child({ kind: "$m.teamId" }),
		"2/value/kind",
		"it is an id, text or number",
	],
	WhereFlag: [
		found({
			find: "notes.findMany",
			args: [{ where: { done: "$m.teamId" } }],
			as: "t",
		}),
		"2/args/0/where/done",
		"boolean is taken",
	],
	Whole: [
		found({ call: "ask", input: "$m" }),
		"2/input",
		'of "teamId", it is an id, text or number, and string is taken',
	],
	Coalesce: [
		child({ text: { expr: { coalesce: ["$m.teamId", "x"] } } }),
		"2/value/text",
		"it is an id, text or number, and string is taken",
	],
	Maybe: [
		[MEMBER[0], { find: "teams.findById", args: ["$m.teamId"], as: "t" }, DONE],
		"1/args/0",
		"it may be missing",
	],
};

describe("the ids of another entity in the steps", () => {
	test("check takes what compiles, and what a plugin derives may be left out (#610)", async () => {
		const spec = site(RIGHT);
		expect(validateSpec(spec)).toEqual([]);
		const dir = await makeProject(generate(spec));
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
	}, 120_000);

	test.each(Object.entries(WRONG))("check refuses %s (#610)", (_, wrong) => {
		const [steps, at, reason] = wrong;
		const issues = validateSpec(site({ Case: steps }));
		expect(
			issues.map(({ code, path }) => `${code}@${path.slice(4).join("/")}`),
		).toEqual([`type_mismatch@${at}`]);
		expect(issues[0]?.message).toContain(reason);
	});

	test("a key of a plugin may be left out of a build when its class takes the value without it (#610)", () => {
		let optional = 0;
		for (const plugin of StdRecordPlugins.list) {
			const { properties } = plugin.record.blueprint as unknown as {
				readonly properties: Readonly<Record<string, unknown>>;
			};
			const Holder = entityOf(
				blueprintOf(() => ({})),
				{
					plugins: () => [plugin],
				} as never,
			) as unknown as {
				safeParse(value: unknown): { readonly issues?: readonly unknown[] };
			};
			const samples: Readonly<Record<string, unknown>> = {
				email: "a@b.co",
				password: "$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2g",
				generation: 0,
				uses: 0,
				step: 0,
				recovery: [],
				scopes: [],
				tags: [],
			};
			const all = Object.fromEntries(
				Object.keys(properties).map((key) => [
					key,
					samples[key] ??
						(/(?:At|Until)$/.test(key) ? "2026-01-01T00:00:00.000Z" : "text"),
				]),
			);
			expect([plugin.name, Holder.safeParse(all).issues]).toEqual([
				plugin.name,
				undefined,
			]);
			for (const key of [undefined, ...Object.keys(properties)]) {
				const values = Object.fromEntries(
					Object.entries(all).filter(([name]) => name !== key),
				);
				const spec = site({
					Case: [
						{
							build: "Held",
							// The hash of a password starts as a reference does.
							values: Object.fromEntries(
								Object.entries(values).map(([name, value]) => [
									name,
									name === "password" ? { literal: value } : value,
								]),
							),
							as: "b",
						},
						DONE,
					],
				}) as unknown as { entities: Record<string, unknown> };
				spec.entities.Held = { fields: {}, plugins: [plugin.name] };
				const taken = Holder.safeParse(values).issues === undefined;
				if (taken && key !== undefined) optional += 1;
				expect([
					`${plugin.name}.${key}`,
					validateSpec(spec as unknown as Spec).length === 0,
				]).toEqual([`${plugin.name}.${key}`, taken]);
			}
		}
		expect(optional).toBeGreaterThan(2);
	});
});

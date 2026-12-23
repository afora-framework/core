import { describe, expect, test } from "bun:test";
import { Delivery, deliveriesOf, sliceOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
	StdUseCases,
	serviceOf,
	toOpenAPI,
	useCaseOf,
} from "../../index";
import { checkedUseCase } from "./checked";

// biome-ignore lint/suspicious/noExplicitAny: standard use cases of many shapes
type Any = any;
const std = StdUseCases.context as Any;

class Device extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, token: ctx.string })),
	{ name: "Device", sensitive: ["token"], change: ["name"] },
) {}
const Devices = repositoryOf({
	entity: Device,
	actions: ["create", "findById", "findMany", "update"],
});
class Account extends entityOf(
	blueprintOf((ctx) => ({ pin: ctx.string })),
	{
		name: "Account",
		sensitive: ["pin"],
		plugins: (plugins) => [plugins.authenticatable],
	},
) {}
const Accounts = repositoryOf({
	entity: Account,
	actions: ["create", "findById", "findByEmail", "update"],
});

const token = { secret: { env: "JWT_SECRET" }, refresh: { expiresIn: 3600 } };
const limitOn = (key: string) => [
	{ per: `input.${key}`, max: 3, window: { hours: 1 } },
];

/** An application whose only job runs `run`. */
const appOf = (run: Any, more: object = {}) => {
	const Deliveries = deliveriesOf();
	return applicationOf({
		name: "shop",
		entities: { Device, Account, Delivery },
		repositories: { Devices, Accounts, Deliveries },
		useCases: { [run.useCaseName]: run },
		delivery: { repository: Deliveries },
		jobs: { work: { run } },
		...more,
		...("repositories" in more
			? { repositories: { ...(more.repositories as object), Deliveries } }
			: {}),
	} as Any);
};

describe("SEC-96: the input of a standard use case keeps what is sensitive", () => {
	const taken: [name: string, make: (more: object) => Any, key: string][] = [
		["create", (more) => std.create(Devices, more), "token"],
		["register", (more) => std.register(Accounts, more), "pin"],
		["login", (more) => std.login(Accounts, more), "password"],
		[
			"changePassword",
			(more) => std.changePassword(Accounts, more),
			"currentPassword",
		],
		[
			"refresh",
			(more) => std.refresh(Accounts, { token, ...more }),
			"refreshToken",
		],
	];

	test.each(taken)(
		"SEC-96: %s is refused as a job and counts by no secret",
		(_name, make, key) => {
			expect(() => appOf(make({}))).toThrow(`sensitive key "${key}"`);
			expect(() => make({ name: "Limited", limits: limitOn(key) })).toThrow(
				"which is sensitive",
			);
		},
	);

	test("SEC-96: a schedule of such a job, and a part of its input, are refused", () => {
		const Create = std.create(Devices, {});
		expect(() =>
			appOf(Create, {
				schedules: {
					nightly: {
						job: "work",
						every: { days: 1 },
						input: { name: "a", token: "b" },
					},
				},
			}),
		).toThrow('sensitive key "token"');
		const Part = useCaseOf({
			name: "Part",
			blueprint: (sliceOf as Any)(Create.blueprint, { token: true }),
			response: blueprintOf(() => ({})),
			steps: [{ return: {} }],
		});
		expect(() => appOf(Part)).toThrow('sensitive key "token"');
	});

	test("SEC-96: an idempotent create is refused by the key it takes", () => {
		const route = { method: "post", path: "/devices" };
		expect(() => std.create(Devices, { idempotent: true, route })).toThrow(
			'"token" of the input is sensitive',
		);
	});

	test("SEC-96: a key the input does not take changes nothing", () => {
		appOf(std.update(Devices, {}));
		appOf(std.create(Devices, { omit: [], values: { token: "x" } }));
		std.create(Devices, { name: "ByName", limits: limitOn("name") });
	});

	test("SEC-96: the job of an email link keeps the email it sends to", () => {
		class Reader extends entityOf(
			blueprintOf((ctx) => ({ email: ctx.email })),
			{ name: "Reader", unique: ["email"], sensitive: ["email"] },
		) {}
		class Link extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Link",
				versioned: true,
				plugins: (plugins) => [plugins.emailLink],
			},
		) {}
		const Mail = serviceOf<{ send(message: unknown): Promise<void> }>("mail");
		const Readers = repositoryOf({
			entity: Reader,
			actions: ["findById", "findByEmail", "create"],
		});
		const Links = repositoryOf({
			entity: Link,
			actions: ["findByEmail", "findByDigest", "create", "update"],
		});
		const Send = std.emailLinkSend(Readers, {
			links: Links,
			mail: Mail,
			url: "https://app.example/enter",
		});
		appOf(Send, {
			entities: { Reader, Link, Delivery },
			repositories: { Readers, Links },
			services: { mail: () => ({ send: async () => {} }) },
		});
	});

	test("SEC-96: the contract of the use case stays the same", () => {
		const Create = std.create(Devices, {});
		const Login = std.login(Accounts, {});
		for (const [Declared, blueprint] of [
			[Create, blueprintOf((ctx) => ({ name: ctx.string, token: ctx.string }))],
			[
				Login,
				blueprintOf((ctx) => ({ email: ctx.email, password: ctx.string })),
			],
		] as Any) {
			const Written = useCaseOf({
				name: "Written",
				blueprint,
				response: Declared.response,
				errors: Declared.errors,
			} as Any) as Any;
			expect(checkedUseCase(Written, Declared)).toBe(Written);
			expect(toOpenAPI({ Input: Declared.blueprint })).toEqual(
				toOpenAPI({ Input: blueprint }),
			);
		}
	});
});

import { describe, expect, expectTypeOf, test } from "bun:test";
import { contractsDocumentOf } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	enumOf,
	inMemoryProvider,
	openapi,
	optionalOf,
	outputOf,
	repositoryOf,
	StdUseCases,
} from "../../index";

class Diagnosis extends enumOf(["CKD", "AKI", "other"], {
	name: "diagnosis",
	default: "AKI",
}) {}

class Patient extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.text,
		diagnosis: Diagnosis,
		stage: ctx.enumOf([1, 2, 3], { default: 2 }),
		ward: optionalOf(ctx.enumOf(["north", "south"], { default: "south" })),
		// No default of its own: the demo value is not one.
		status: ctx.enumOf(["active", "discharged"]),
		notes: ctx.string({ default: "none" }),
	})),
	{ change: ["diagnosis", "stage"] },
) {}

class Member extends entityOf(
	blueprintOf((ctx) => ({
		plan: ctx.enumOf(["free", "paid"], { default: "free" }),
	})),
	{ plugins: (ctx) => [ctx.authenticatable] },
) {}

function domain() {
	const Patients = repositoryOf({
		entity: Patient,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "update"],
	});
	const Members = repositoryOf({
		entity: Member,
		provider: inMemoryProvider(),
		actions: ["create", "findByEmail"],
	});
	const Clinic = commandOf({
		name: "Clinic",
		useCases: (ctx) => ({
			admit: ctx.create(Patients),
			change: ctx.update(Patients),
			register: ctx.register(Members),
			transfer: ctx.create(Patients, {
				name: "TransferPatient",
				before: ({ input }) => {
					expectTypeOf(input.diagnosis).toEqualTypeOf<
						"CKD" | "AKI" | "other"
					>();
					return { ...input, name: `${input.name}: ${input.diagnosis}` };
				},
			}),
			fixed: ctx.create(Patients, {
				name: "FixedPatient",
				values: { diagnosis: "CKD" },
			}),
		}),
	});
	return { Patients, Members, Clinic };
}

const given = { name: "Ana", status: "active", notes: "" } as const;

describe("create and register with an enum that declares a default", () => {
	test("create gives the entity the default of a key the input leaves out (#554)", async () => {
		const { Clinic, Patients } = domain();
		const { item } = await Clinic.run("admit", given);
		expect([item.diagnosis, item.stage, item.ward]).toEqual([
			"AKI",
			2,
			"south",
		]);
		const stored = await Patients.findById(item.id);
		expect(stored?.diagnosis).toBe("AKI");
	});

	test("create keeps the value the input gives, and still refuses one that is not of the enum (#554)", async () => {
		const { Clinic } = domain();
		const { item } = await Clinic.run("admit", {
			...given,
			diagnosis: "other",
			stage: 3,
			ward: "north",
		});
		expect([item.diagnosis, item.stage, item.ward]).toEqual([
			"other",
			3,
			"north",
		]);
		await expect(
			Clinic.run("admit", { ...given, diagnosis: "flu" as never }),
		).rejects.toThrow('"diagnosis" must be equal');
	});

	test("register gives the default too (#554)", async () => {
		const { Clinic } = domain();
		const { item } = await Clinic.run("register", {
			email: "ana@example.com",
			password: "Secret#123",
		});
		expect(item.plan).toBe("free");
	});

	test("an enum with no default, and the default of another property, stay required (#554)", async () => {
		const { Clinic } = domain();
		await expect(Clinic.run("admit", { name: "Ana" } as never)).rejects.toThrow(
			'"status" is required (and 1 more)',
		);
	});

	test("before gets the input with the default, and values wins over it (#554)", async () => {
		const { Clinic } = domain();
		const moved = await Clinic.run("transfer", given);
		expect(moved.item.name).toBe("Ana: AKI");
		const fixed = await Clinic.run("fixed", given);
		expect(fixed.item.diagnosis).toBe("CKD");
	});

	test("the constructor of the entity and update do not use the default (#554)", async () => {
		expect(() => new Patient(given as never)).toThrow();
		const { Clinic } = domain();
		const { item } = await Clinic.run("admit", { ...given, diagnosis: "CKD" });
		const changed = await Clinic.run("change", { id: item.id, stage: 1 });
		expect([changed.item.diagnosis, changed.item.stage]).toEqual(["CKD", 1]);
	});

	test("the default of `with` stays the demo value (#554)", async () => {
		class Visit extends entityOf(
			blueprintOf((ctx) => ({
				kind: ctx.enumOf(["first", "return"]).with({ default: "return" }),
			})),
		) {}
		const Visits = repositoryOf({
			entity: Visit,
			provider: inMemoryProvider(),
			actions: ["create"],
		});
		const Agenda = commandOf({
			name: "Agenda",
			useCases: (ctx) => ({ book: ctx.create(Visits) }),
		});
		await expect(Agenda.run("book", {} as never)).rejects.toThrow(
			'"kind" is required',
		);
	});

	test("the input type, OpenAPI and the contracts have the key optional (#554)", () => {
		const { Clinic, Patients, Members } = domain();
		expectTypeOf<Parameters<typeof Clinic.run<"admit">>[1]>().toEqualTypeOf<{
			readonly name: string;
			readonly diagnosis?: "CKD" | "AKI" | "other" | undefined;
			readonly stage?: 1 | 2 | 3 | undefined;
			readonly ward?: "north" | "south" | undefined;
			readonly status: "active" | "discharged";
			readonly notes: string;
		}>();
		const document = outputOf({
			name: "Clinic",
			commands: [Clinic],
			pipe: [openapi({ info: { title: "Clinic", version: "1.0.0" } })],
		}).build();
		const admit = (
			document.paths["/clinic/admit"] as unknown as {
				post: {
					requestBody: {
						content: Record<string, { schema: { required: string[] } }>;
					};
				};
			}
		).post;
		expect(
			admit.requestBody.content["application/json"]?.schema.required,
		).toEqual(["name", "status", "notes"]);
		const { operations } = outputOf({ name: "Clinic", commands: [Clinic] });
		const contracts = contractsDocumentOf(operations, { contracts: {} });
		expect(contracts.useCases).toMatchObject({
			CreatePatient: {
				input: {
					fields: {
						stage: { default: 2, optional: true },
					},
				},
			},
		});
		const App = applicationOf({
			name: "clinic",
			entities: { Patient, Member },
			repositories: { Patients, Members },
			commands: { Clinic },
		});
		const input = App.describe().useCases.CreatePatient?.input as Record<
			string,
			{ optional?: boolean }
		>;
		expect(
			Object.keys(input).filter((key) => input[key]?.optional === true),
		).toEqual(["diagnosis", "stage", "ward"]);
	});

	test("a key that is a parameter of the path of the route stays required (#554)", async () => {
		const { Patients } = domain();
		const Wards = commandOf({
			name: "Wards",
			useCases: (ctx) => ({
				admit: ctx.create(Patients, {
					route: { method: "post", path: "/diagnoses/{diagnosis}/patients" },
				}),
			}),
		});
		expectTypeOf<Parameters<typeof Wards.run<"admit">>[1]>().toEqualTypeOf<{
			readonly name: string;
			readonly diagnosis: "CKD" | "AKI" | "other";
			readonly stage?: 1 | 2 | 3 | undefined;
			readonly ward?: "north" | "south" | undefined;
			readonly status: "active" | "discharged";
			readonly notes: string;
		}>();
		await expect(Wards.run("admit", given as never)).rejects.toThrow(
			'"diagnosis" is required',
		);
	});

	test("the refusal of a token key says omit only for an optional key (#554)", () => {
		const Staff = blueprintOf((ctx) => ({
			role: ctx.enumOf(["user", "admin"], { default: "user" }),
			unit: ctx.optional.string,
		}));
		const messageFor = (key: "role" | "unit"): string => {
			class Someone extends entityOf(Staff, {
				plugins: (ctx) => [ctx.authenticatable],
			}) {}
			const People = repositoryOf({
				entity: Someone,
				provider: inMemoryProvider(),
				actions: ["create", "findByEmail"],
			});
			const std = StdUseCases.context;
			std.login(People, {
				token: { secret: { env: "JWT_SECRET" }, claims: { claim: key } },
			});
			try {
				std.register(People);
			} catch (error) {
				return (error as Error).message;
			}
			return "";
		};
		expect(messageFor("role")).toContain("from its input: set it in values");
		expect(messageFor("unit")).toContain("omit it or set it in values");
	});
});

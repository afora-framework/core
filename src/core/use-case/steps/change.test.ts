import { describe, expect, test } from "bun:test";
import { blueprintOf } from "../../../index";
import {
	InvalidCredentials,
	invalidStep,
	RUNNERS,
	sample,
	seedUser,
	User,
	UserResponse,
	usersRepository,
} from "./steps.fixtures";

const build = {
	build: User,
	values: { name: "$input.name", email: "$input.email", password: "h" },
	as: "user",
};

describe.each(RUNNERS)("change, on %s", (_, { useCaseOf, stepsCase }) => {
	test("calls the change method of the key and binds the record", async () => {
		const Case = stepsCase({
			response: UserResponse,
			steps: [
				build,
				{ change: "$user", key: "name", value: "Bia", as: "renamed" },
				{ return: { user: "$renamed" } },
			],
		});
		const { user } = (await new Case(sample).execute()) as { user: User };
		expect(user.name).toBe("Bia");
	});

	test("a key that the built class does not change is rejected at declaration", () => {
		const details = invalidStep(() =>
			stepsCase({
				steps: [
					build,
					{ change: "$user", key: "email", value: "x@example.com" },
					{ return: {} },
				],
			}),
		);
		expect(details).toMatchObject({ index: 1, code: "invalid_change_key" });
	});

	test("a class that is not statically known is checked at execution", async () => {
		const Users = usersRepository();
		await seedUser(Users);
		const Case = stepsCase({
			dependencies: { users: Users },
			steps: [
				{ find: "users.findByEmail", args: ["$input.email"], as: "found" },
				{ change: "$found", key: "email", value: "x@example.com" },
				{ return: {} },
			],
		});
		const error = await new Case(sample).execute().catch((e) => e);
		expect(error.name).toBe("InvalidUseCaseStep");
		expect(error.message).toContain("Invalid step 1");
	});

	test("a target that is not a record throws InvalidUseCaseStep with the index", async () => {
		const Case = stepsCase({
			steps: [
				{ change: "$input.name", key: "name", value: "x" },
				{ return: {} },
			],
		});
		const error = await new Case(sample).execute().catch((e) => e);
		expect(error.name).toBe("InvalidUseCaseStep");
		expect(error.layer).toBe("use-case");
	});

	test("ifPresent skips the change of a value that is absent", async () => {
		const Input = blueprintOf((ctx) => ({
			name: ctx.string,
			email: ctx.email,
			plainPassword: ctx.string,
			nickname: ctx.optional.string,
		}));
		const Case = stepsCase({
			blueprint: Input,
			response: UserResponse,
			steps: [
				build,
				{
					change: "$user",
					key: "name",
					value: "$input.nickname",
					ifPresent: true,
					as: "renamed",
				},
				{ return: { user: "$renamed" } },
			],
		});
		const kept = (await new Case(sample).execute()) as { user: User };
		expect(kept.user.name).toBe("Ana");
		const changed = (await new Case({
			...sample,
			nickname: "Bia",
		}).execute()) as { user: User };
		expect(changed.user.name).toBe("Bia");
	});

	test("a strict change with ifPresent changes the key only when the input has it (#428)", async () => {
		const Input = blueprintOf((ctx) => ({
			email: ctx.email,
			newName: ctx.optional.string,
		}));
		const Users = usersRepository();
		const seeded = await seedUser(Users);
		class Rename extends useCaseOf({
			name: "Rename",
			blueprint: Input,
			response: UserResponse,
			dependencies: { users: Users },
			errors: [InvalidCredentials],
			strictSteps: true,
			steps: [
				{ find: "users.findByEmail", args: ["$input.email"], as: "found" },
				{ ensure: "exists", value: "$found", error: InvalidCredentials },
				{
					change: "$found",
					key: "name",
					value: "$input.newName",
					ifPresent: true,
				},
				{ update: "users", value: "$found", as: "saved" },
				{ return: { user: "$saved" } },
			],
		}) {}
		const kept = await new Rename({ email: sample.email }).execute();
		expect(kept.user.name).toBe(seeded.name);
		expect(kept.user.updatedAt).toEqual(seeded.updatedAt);
		const changed = await new Rename({
			email: sample.email,
			newName: "Bia",
		}).execute();
		expect(changed.user.name).toBe("Bia");
		expect(changed.user.updatedAt).not.toEqual(seeded.updatedAt);
	});

	test("ifPresent must be a boolean", () => {
		expect(
			invalidStep(() =>
				stepsCase({
					steps: [
						build,
						{ change: "$user", key: "name", value: "x", ifPresent: "yes" },
						{ return: {} },
					],
				}),
			).code,
		).toBe("invalid_step");
	});

	test("the target must be a reference", () => {
		expect(
			invalidStep(() =>
				stepsCase({
					steps: [
						build,
						{ change: "user", key: "name", value: "x" },
						{ return: {} },
					],
				}),
			).code,
		).toBe("invalid_reference");
	});
});

import { Password } from "@afora/core";
import { type App, User } from "./domain";

/**
 * Adds a writer. No route does: whoever runs the newsletter calls this, with
 * the started application.
 */
export async function addWriter(
	app: typeof App,
	{ name, email, password }: { name: string; email: string; password: string },
): Promise<User> {
	return app.repositories.Users.create(
		new User({
			name,
			email,
			password: (await Password.hash(password)).value as string,
			roles: ["writer"],
		}),
	);
}

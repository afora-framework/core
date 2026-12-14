import { blueprintOf, outputOf } from "@afora/core";
import { express } from "@afora/express";
import {
	Body,
	Controller,
	Module,
	Post,
	StandardSchemaValidationPipe,
	UsePipes,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Accounts } from "./accounts";
import { UsersModule } from "./nestjs";

// A field of afora validating inside a Nest pipe: a blueprint is a Standard Schema.
const Contact = blueprintOf((ctx) => ({ name: ctx.text, email: ctx.email }));

@Controller("contacts")
@UsePipes(new StandardSchemaValidationPipe({ transform: true }))
export class ContactsController {
	@Post()
	add(@Body({ schema: Contact }) contact: { name: string; email: string }) {
		return { contact };
	}
}

@Module({ imports: [UsersModule], controllers: [ContactsController] })
export class AppModule {}

export async function createApp() {
	const nest = await NestFactory.create(AppModule);
	const server = nest.getHttpAdapter().getInstance(); // the Express app Nest runs on
	// The routes of afora are added to it, under /api, before Nest starts listening.
	outputOf({
		name: "Api",
		commands: [Accounts],
		pipe: [express({ basePath: "/api" }, { app: server })],
	}).build();
	return nest;
}

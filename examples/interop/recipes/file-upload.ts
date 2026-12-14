import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import { keyOf, Storage, type StorageService } from "@afora/storage";

class UploadAvatar extends useCaseOf({
	name: "UploadAvatar",
	blueprint: blueprintOf((ctx) => ({
		avatar: ctx.fileOf({
			types: ["image/png", "image/jpeg"],
			maxBytes: 1_000_000,
		}),
	})),
	response: blueprintOf((ctx) => ({
		key: ctx.string,
		bytes: ctx.integer,
		url: ctx.optional.url,
	})),
	route: { method: "post", path: "/avatars" },
	dependencies: { storage: Storage },
}) {
	override async execute() {
		const { avatar } = this.input;
		const { storage } = this.dependencies;
		// A new id and the extension of the type fileOf checked: never the client's file name.
		const key = keyOf("avatars", avatar.type);
		const stored = await storage.put(key, avatar, { contentType: avatar.type });
		const url = await storage.url(key, { expiresIn: 3600 }); // undefined in memory
		return { key, bytes: stored.bytes, url }; // what was made of the file, not the file
	}
}

const Avatars = commandOf({
	name: "Avatars",
	useCases: { uploadAvatar: UploadAvatar },
});
const Api = outputOf({ name: "Api", commands: [Avatars], pipe: [hono({})] });

export const appWith = (storage: StorageService) =>
	applicationOf({
		name: "avatars",
		useCases: { UploadAvatar },
		commands: { Avatars },
		outputs: { Api },
		services: { storage: () => storage },
	});

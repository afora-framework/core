import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import { keyOf, Storage, type StorageService } from "@afora/storage";
import { localStorage } from "@afora/storage/std";
import { memoryStorage } from "@afora/storage/testing";

// An upload through a Hono output: a multipart body read and checked by
// ctx.fileOf, stored through the Storage service under a key of keyOf.
class UploadAvatar extends useCaseOf({
	name: "UploadAvatar",
	blueprint: blueprintOf((ctx) => ({
		userId: ctx.string,
		avatar: ctx.fileOf({
			types: ["image/png", "image/jpeg"],
			maxBytes: 1_000_000,
		}),
	})),
	response: blueprintOf((ctx) => ({ key: ctx.string, bytes: ctx.integer })),
	route: { method: "put", path: "/users/{userId}/avatar" },
	dependencies: { storage: Storage },
}) {
	override async execute() {
		const { avatar } = this.input;
		const { key, bytes } = await this.dependencies.storage.put(
			keyOf("avatars", avatar.type),
			avatar,
			{ contentType: avatar.type },
		);
		return { key, bytes };
	}
}

const Users = commandOf({
	name: "Users",
	useCases: { uploadAvatar: UploadAvatar },
});
const Api = outputOf({ name: "Api", commands: [Users], pipe: [hono({})] });
const apiWith = (storage: StorageService) =>
	applicationOf({
		name: "avatars",
		useCases: { UploadAvatar },
		commands: { Users },
		outputs: { Api },
		services: { storage: () => storage },
	}).outputs.Api.build();

const png = () => {
	const bytes = new Uint8Array(64);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	for (let i = 8; i < bytes.length; i++) bytes[i] = i;
	return bytes;
};
const upload = (api: ReturnType<typeof apiWith>, file: File) => {
	const form = new FormData();
	form.set("avatar", file);
	return api.request("/users/u1/avatar", { method: "PUT", body: form });
};

const base = mkdtempSync(join(tmpdir(), "afora-upload-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("an upload through Hono, stored by @afora/storage", () => {
	for (const [name, make] of [
		["memoryStorage", () => memoryStorage()],
		["localStorage", () => localStorage({ directory: join(base, "files") })],
	] as const) {
		test(`stores the file and reads it back, with no file name of the client in the key (${name}) (#331)`, async () => {
			const storage = make();
			const api = apiWith(storage);
			const bytes = png();
			const response = await upload(
				api,
				new File([bytes], "../../etc/evil name.php.png", { type: "image/png" }),
			);
			expect(response.status).toBe(200);
			const { key, bytes: size } = (await response.json()) as {
				key: string;
				bytes: number;
			};
			expect(size).toBe(64);
			expect(key).toMatch(/^avatars\/[0-9a-f-]{36}\.png$/);
			for (const part of ["evil", "etc", "..", "php", " "]) {
				expect(key).not.toContain(part);
			}
			const stored = await storage.get(key);
			expect(new Uint8Array(await (stored as Blob).arrayBuffer())).toEqual(
				bytes,
			);
			expect(stored?.type).toBe("image/png");
		});
	}

	test("a file that only claims to be a PNG is refused before the storage sees it (#331)", async () => {
		const storage = memoryStorage();
		const response = await upload(
			apiWith(storage),
			new File(["<?php echo 1;"], "a.png", { type: "image/png" }),
		);
		expect(response.status).toBe(400);
		expect(storage.keys()).toEqual([]);
	});

	test("nothing is written outside the directory of localStorage (#331)", () => {
		expect(readdirSync(base)).toEqual(["files"]);
	});
});

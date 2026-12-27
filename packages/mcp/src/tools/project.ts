import { Type } from "typebox";
import {
	applicationOf,
	describeApp,
	extractFromApp,
	ToolError,
} from "../extract";
import {
	projectDifferences,
	projectViewOfDescription,
	projectViewOfSpec,
} from "../project-view";
import { readSpec, validateInProject } from "../spec-file";
import { json, type ToolDefinition } from "./shared";

export const aforaProjectTool: ToolDefinition = {
	name: "afora_project",
	description:
		"The project as a map, read-only: entities, repositories, every operation with its implementation, route, access and id paths, and the routes of each output. Reads the application (--app or `app`) or afora.json; with both, `drift` lists where they differ, and `advice` lists what the core offers that the project does not use. Call it before adding a use case or a route.",
	inputSchema: json(
		Type.Object(
			{
				app: Type.Optional(
					Type.String({
						description:
							'An application of the project, as "src/app.ts#App" (path and export). Defaults to the --app the server was started with.',
					}),
				),
				compare: Type.Optional(
					Type.Boolean({
						description:
							"Compare the application with afora.json when the project has both, and report the differences in `drift`. Default true.",
					}),
				),
				source: Type.Optional(
					Type.Union([Type.Literal("app"), Type.Literal("file")], {
						description:
							'Where to read the project from: "file" is afora.json, "app" the application. By default the application when one is known, else afora.json.',
					}),
				),
			},
			{ additionalProperties: false },
		),
	),
	readOnly: true,
	async handle(args, project) {
		const { source } = args;
		if (source !== undefined && source !== "app" && source !== "file") {
			throw new ToolError('`source` must be "app" or "file".');
		}
		if (source === "file" && typeof args.app === "string") {
			throw new ToolError(
				'`app` names an application, and `source` is "file": give one of them.',
			);
		}
		const app = applicationOf(project.root, args.app, project.app);
		if (source === "app" && !app) {
			throw new ToolError(
				'No application is known. Pass `app` ("src/app.ts#App") or start the server with --app.',
			);
		}
		const spec = await readSpec(project);
		const inherits = (spec?.extends?.length ?? 0) > 0;
		/** The description of the application, read once; undefined when it cannot be. */
		let described: Promise<unknown> | undefined;
		const describedApp = () => {
			if (!app) return Promise.resolve(undefined);
			described ??= describeApp(project.root, app);
			return described;
		};
		/** Stages named by an import are opaque in the file: the application tells which they are. */
		const hasImportedStage = Object.values(
			(spec as { outputs?: Record<string, { pipe?: unknown[] }> } | undefined)
				?.outputs ?? {},
		).some((output) =>
			(output?.pipe ?? []).some(
				(stage) =>
					typeof stage === "object" &&
					stage !== null &&
					typeof (stage as { import?: unknown }).import === "string",
			),
		);
		const knownApplication =
			spec && app && args.compare !== false && hasImportedStage
				? await describedApp().catch(() => undefined)
				: undefined;
		const checked = spec ? await validateInProject(project, spec) : undefined;
		const fromFile = checked
			? projectViewOfSpec(checked.complete, knownApplication)
			: undefined;
		/**
		 * `view` with the operations that may lack an owner among its notes, as
		 * `afora_spec_validate` tells them: of afora.json, else of the spec the
		 * application gives, when it gives one (code needs `imports`).
		 */
		const withOwnerNotes = async <View extends { notes: readonly string[] }>(
			view: View,
		): Promise<View> => {
			const found =
				checked ??
				(await extractFromApp(project, app as string)
					.then((extracted) => validateInProject(project, extracted))
					.catch(() => undefined));
			const missing = (found?.notes ?? [])
				.filter(({ code }) => code === "owner_not_declared")
				.map(({ message }) => message);
			return { ...view, notes: [...view.notes, ...missing] };
		};
		/** The differences between the two, when the project has both and they can be read. */
		const driftOf = async (
			application?: ReturnType<typeof projectViewOfDescription>,
		) => {
			if (args.compare === false || !app || !fromFile) return {};
			try {
				const fromApp =
					application ?? projectViewOfDescription(await describedApp());
				const differences = projectDifferences(
					fromApp,
					fromFile,
					inherits,
					// What these top-level settings of the file generate.
					[
						...(spec?.delivery === undefined ? [] : ["Deliveries", "Delivery"]),
						...(spec?.idempotency === undefined
							? []
							: ["IdempotencyKeys", "IdempotencyKey"]),
						...(spec?.audit === undefined
							? []
							: ["AuditEntries", "AuditEntry"]),
					],
				);
				return {
					drift: {
						between: [app, "afora.json"],
						inSync: differences.length === 0,
						differences,
					},
				};
			} catch (error) {
				return {
					drift: {
						between: [app, "afora.json"],
						error: `The application could not be read: ${error instanceof Error ? error.message : String(error)}`,
					},
				};
			}
		};
		if (app && source !== "file") {
			const view = projectViewOfDescription(await describedApp());
			return {
				source: "app",
				app,
				...(await withOwnerNotes(view)),
				...(await driftOf(view)),
			};
		}
		if (!spec) {
			throw new ToolError(
				source === "file"
					? "There is no afora.json in the project."
					: 'There is no afora.json and no application was given. Pass `app` ("src/app.ts#App"), start the server with --app, or create a spec with afora_spec_upsert.',
			);
		}
		return {
			source: "file",
			...(await withOwnerNotes(fromFile as NonNullable<typeof fromFile>)),
			...(await driftOf()),
		};
	},
};

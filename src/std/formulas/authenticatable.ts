import { Type } from "typebox";
import { InvalidFormulaOption } from "../../core/formula/exceptions";
import { formulaOf } from "../../core/formula/formula";
import type {
	FormulaModel,
	IFormula,
} from "../../core/formula/types/formula.interface";
import { propertyOf } from "../../core/property/property";
import { Authenticatable } from "../record-plugins";
import { CALLER } from "./caller";

const Text = Type.String({ minLength: 1 });
const Seconds = Type.Integer({ minimum: 1 });

/**
 * The tokens of `login` and `refresh`. The secret is the name of its
 * environment variable: the options of a formula are described.
 */
const Tokens = propertyOf({
	name: "tokens",
	schema: Type.Object(
		{
			secret: Type.Object({ env: Text }, { additionalProperties: false }),
			refresh: Type.Object(
				{ expiresIn: Seconds },
				{ additionalProperties: false },
			),
			expiresIn: Type.Optional(Seconds),
			issuer: Type.Optional(Text),
			audience: Type.Optional(Text),
			algorithm: Type.Optional(
				Type.Union([
					Type.Literal("HS256"),
					Type.Literal("HS384"),
					Type.Literal("HS512"),
				]),
			),
			scopes: Type.Optional(Type.Immutable(Type.Array(Text))),
			scopesFrom: Type.Optional(Text),
			claims: Type.Optional(Type.Record(Type.String(), Text)),
		},
		{ additionalProperties: false },
	),
});

/** Values by key of the entity. */
const Values = propertyOf({
	name: "values",
	schema: Type.Record(Type.String(), Type.Unknown()),
});

/** The options of `authenticatable`. */
export type AuthenticatableOptions = {
	/** The tokens `login` and `refresh` give: `{ secret: { env }, refresh: { expiresIn } }`, and what the option `token` of `login` takes. */
	readonly token: { readonly type: "value"; readonly field: typeof Tokens };
	/** What a new account starts with, which `register` never takes from the caller: `{ roles: ["member"] }`. */
	readonly values: {
		readonly type: "value";
		readonly field: typeof Values;
		readonly optional: true;
	};
};

/** What `authenticatable` gives besides the record plugin. */
export interface AuthenticatableParts {
	readonly useCases: {
		readonly register: { readonly plugin: "register" };
		readonly login: { readonly plugin: "login" };
		readonly refresh: { readonly plugin: "refresh" };
		readonly logout: { readonly plugin: "logout" };
		readonly changePassword: { readonly plugin: "changePassword" };
	};
}

/** The key of `verifiable` that says an email is proven, which only its link does. */
const PROOF = "emailVerifiedAt";

/** The options of `register`: `values`, and nothing of the proof of an email. */
function registerOptionsOf(
	model: FormulaModel,
	values: Readonly<Record<string, unknown>> | undefined,
): { readonly options?: Readonly<Record<string, unknown>> } {
	const verifiable = model.has("verifiable");
	const own = Object.keys(values ?? {}).find(
		(key) =>
			key === "email" || key === "password" || (verifiable && key === PROOF),
	);
	if (own !== undefined) {
		throw new InvalidFormulaOption({
			source: model.name,
			details: {
				formula: "authenticatable",
				option: "values",
				reason:
					own === PROOF
						? `"${own}" would say that no account has yet proven its email, or that every one has: emailVerifyFinish sets it`
						: `"${own}" is what each caller of register gives`,
			},
		});
	}
	const options = {
		...(values === undefined ? {} : { values }),
		...(verifiable ? { omit: [PROOF] } : {}),
	};
	return Object.keys(options).length === 0 ? {} : { options };
}

/**
 * The `Authenticatable` plugin with the use cases of an account: `register`,
 * `login`, `refresh`, `logout` and `changePassword`, which a caller does only
 * to its own.
 */
export const authenticatable: IFormula<
	"authenticatable",
	readonly [typeof Authenticatable],
	AuthenticatableOptions,
	AuthenticatableParts
> = formulaOf("authenticatable", {
	description:
		"An email and a password, and the use cases of an account: register, sign in and out, refresh the token, change the password.",
	plugins: [Authenticatable],
	// each reaches the account whose credentials it asks for, and `ownable` adds
	// the owner to `register`
	carriesOwner: true,
	keeps: {
		register: {
			reason:
				"it hashes the password, and takes nothing else a caller could give itself",
			omittable: true,
		},
		login: {
			reason:
				"it answers a wrong password and an unknown email alike, in the same time",
			omittable: true,
		},
		refresh: {
			reason:
				"it takes only a refresh token that this application signed, of an account that still exists",
			omittable: true,
		},
		changePassword: {
			reason:
				"it asks for the current password, and changes only that of who calls",
			omittable: true,
		},
	},
	sensitive: {
		password: "Signs an account in, by the hash it keeps.",
	},
	options: {
		token: { type: "value", field: Tokens },
		values: { type: "value", field: Values, optional: true },
	},
	give: (model, { token, values }) => ({
		useCases: {
			register: {
				plugin: "register",
				...registerOptionsOf(model, values),
				route: { method: "post", path: "", status: 201 },
			},
			login: {
				plugin: "login",
				options: { token },
				route: { method: "post", path: "/login" },
			},
			refresh: {
				plugin: "refresh",
				options: { token },
				route: { method: "post", path: "/refresh" },
			},
			logout: {
				plugin: "logout",
				route: { method: "post", path: "/logout" },
			},
			changePassword: {
				plugin: "changePassword",
				options: { owner: { key: "id", context: "userId" } },
				route: { method: "post", path: "/{id}/password" },
				access: CALLER,
			},
		},
	}),
});

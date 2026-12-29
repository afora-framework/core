// biome-ignore-all lint/suspicious/noExplicitAny: the application is declared per version, so its types are not known here
/** The accounts beta 7 stores: sessions, links, factors, keys and teams. */
import { DEVICE, type declareWork, totpAt, WORK_PASSWORD } from "../../app/work";

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

export async function recordAccounts(
	work: ReturnType<typeof declareWork>,
	sql: boolean,
) {
	const { app, http, tokenTo } = work;
	const run = app.commands as any;
	const signUp = async (name: string) => {
		const email = `${name}@example.com`;
		const { item } = await run.Auth.run("register", {
			email,
			password: WORK_PASSWORD,
		});
		return { id: item.id as string, email };
	};
	const as = (userId: string) => ({ context: { userId } });

	const ana = await signUp("ana");
	const session = await run.Auth.run(
		"login",
		{ email: ana.email, password: WORK_PASSWORD },
		DEVICE,
	);

	const bia = await signUp("bia");
	const { secret } = await run.Auth.run(
		"start",
		{ id: bia.id, currentPassword: WORK_PASSWORD },
		as(bia.id),
	);
	const { recoveryCodes } = await run.Auth.run(
		"confirm",
		{ id: bia.id, code: await totpAt(secret, Date.now()) },
		as(bia.id),
	);
	const challenge = async () =>
		(
			await run.Auth.run(
				"login",
				{ email: bia.email, password: WORK_PASSWORD },
				DEVICE,
			)
		).challenge as string;
	await run.Auth.run(
		"verify",
		{ challenge: await challenge(), code: recoveryCodes[0] },
		DEVICE,
	);
	const openChallenge = await challenge();

	// A second factor half turned on: a secret waits for its first code.
	const kai = await signUp("kai");
	const started = await run.Auth.run(
		"start",
		{ id: kai.id, currentPassword: WORK_PASSWORD },
		as(kai.id),
	);

	/** Two changes of an email: one confirmed, one still waiting. */
	const changes: Record<string, { id: string; token: string }> = {};
	for (const name of ["iris", "jo"]) {
		const account = await signUp(name);
		await run.Auth.run(
			"changeEmail",
			{
				id: account.id,
				currentPassword: WORK_PASSWORD,
				email: `${name}.new@example.com`,
			},
			as(account.id),
		);
		await app.deliveries.drain();
		changes[name] = {
			id: account.id,
			token: tokenTo(`${name}.new@example.com`) as string,
		};
	}
	await run.Auth.run("verifyEmail", { token: changes.iris?.token });

	/** Two password links: one redeemed, one not. */
	const [cid, duda] = [await signUp("cid"), await signUp("duda")];
	for (const { email } of [cid, duda])
		await http("/reset", { email });
	await app.deliveries.drain();
	const usedReset = tokenTo(cid.email) as string;
	const openReset = tokenTo(duda.email) as string;
	await run.Auth.run("resetFinish", {
		token: usedReset,
		password: `${WORK_PASSWORD}-new`,
	});

	/** Two sign-in links: one redeemed, one not. */
	const readers = app.repositories.Readers as any;
	const links: Record<string, { token: string; cookie: string }> = {};
	for (const name of ["eva", "fabi"]) {
		const email = `${name}@example.com`;
		await readers.create({ email, plan: "free" });
		const started = await http("/link", { email });
		await app.deliveries.drain();
		links[name] = {
			token: tokenTo(email) as string,
			cookie: started.cookies[0].split(";")[0],
		};
	}
	const entered = await http(
		"/enter",
		{ token: links.eva?.token },
		{ cookie: links.eva?.cookie as string },
	);
	if (entered.status !== 200) throw new Error("The link did not sign in.");

	/** A team needs transactions, which DynamoDB has none of. */
	const invite = async () => {
		const { item: workspace } = await run.Crews.run(
			"create",
			{ title: "One" },
			as(ana.id),
		);
		const inWorkspace = {
			context: { userId: ana.id, workspaceId: workspace.id },
		};
		const invited = async (email: string) => {
			await run.Crews.run("invite", { email, role: "writer" }, inWorkspace);
			await app.deliveries.drain();
			return tokenTo(email) as string;
		};
		const [gil, hana] = [await signUp("gil"), await signUp("hana")];
		const used = await invited(gil.email);
		const open = await invited(hana.email);
		await run.Crews.run("join", { token: used }, as(gil.id));
		if (!used || !open) throw new Error("No invitation was sent.");
		return { used, open, account: hana.id, workspaceId: workspace.id as string };
	};
	const invitation = sql ? await invite() : undefined;

	const principal = { principal: { subject: ana.id, scopes: ["read"] } };
	const invoke = async (id: string, input: object) => {
		const answer = await app.outputs.Api.operations
			.find((operation: any) => operation.id === id)
			.invoke(input, principal);
		return answer.value ?? answer;
	};
	const made = await invoke("Access.create", {
		name: "program",
		scopes: ["read"],
	});
	const expiring = await invoke("Access.create", {
		name: "expiring",
		scopes: ["read"],
		expiresAt: "2100-01-01T00:00:00.000Z",
	});
	const revoked = await invoke("Access.create", {
		name: "revoked",
		scopes: ["read"],
	});
	await invoke("Access.revoke", { id: revoked.item.id });
	await (app.repositories.Identities as any).create({
		issuer: "https://id.stored.test",
		subject: "subject-1",
		userId: ana.id,
	});

	const held = {
		ana: {
			...ana,
			token: session.token,
			refreshToken: session.refreshToken,
		},
		bia: { ...bia, secret, recoveryCodes: [...recoveryCodes], openChallenge },
		reset: { used: usedReset, open: openReset, email: duda.email },
		link: { used: links.eva, open: links.fabi, token: entered.json.token },
		...(invitation && { invite: invitation }),
		apiKey: made.key as string,
		expiringKey: expiring.key as string,
		revokedKey: revoked.key as string,
		kai: { ...kai, secret: started.secret as string },
		change: { used: changes.iris, open: changes.jo },
		identity: { issuer: "https://id.stored.test", subject: "subject-1" },
		devices: plain(await (app.repositories.Devices as any).findMany({})),
		...(sql && {
			members: plain(await (app.repositories.Members as any).findMany({})),
		}),
	};
	const missing = Object.entries({
		token: held.ana.token,
		refreshToken: held.ana.refreshToken,
		openChallenge,
		usedReset,
		openReset,
		openLink: held.link.open?.token,
		apiKey: held.apiKey,
		expiringKey: held.expiringKey,
		revokedKey: held.revokedKey,
		pendingSecret: held.kai.secret,
		openChange: held.change.open?.token,
	})
		.filter(([, value]) => typeof value !== "string" || value === "")
		.map(([name]) => name);
	if (missing.length > 0) throw new Error(`Nothing held: ${missing}.`);
	return held;
}

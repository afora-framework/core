/** What `POST /uploads` answers. */
interface Requested {
	id: string;
	url: string;
	method: string;
	headers: Record<string, string>;
}

/** Sends a file straight to the storage. Gives the id of the upload. */
export async function upload(
	file: File,
	api: string,
	token: string,
): Promise<string> {
	const call = async <Answer>(path: string, body = {}): Promise<Answer> => {
		const response = await fetch(`${api}${path}`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		});
		if (!response.ok) throw new Error(`${path}: ${response.status}`);
		return (await response.json()) as Answer;
	};

	const { id, url, method, headers } = await call<Requested>("/uploads", {
		contentType: file.type,
		bytes: file.size,
	});
	// To another origin: no token of yours, no cookie, only the signed headers
	const sent = await fetch(url, {
		method,
		headers,
		body: file,
		credentials: "omit",
	});
	// 412: a first try arrived and its answer was lost. The confirmation tells
	if (!sent.ok && sent.status !== 412) {
		throw new Error(`The storage answered ${sent.status}`);
	}
	await call(`/uploads/${id}/confirm`);
	return id;
}

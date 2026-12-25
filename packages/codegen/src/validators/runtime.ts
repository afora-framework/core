/*! The character map of `toSlug` is ported from slugify 1.6.9, Copyright (c) Simeon Velichkov <simeonvelichkov@gmail.com>, MIT License; its full text is at https://github.com/simov/slugify/blob/master/LICENSE */

// The runtime of the validators `afora-codegen validators` writes: what a
// blueprint of @afora/core does to a value, without @afora/core or TypeBox.
// Each validator is a plan (the fields of a blueprint, the schema and the
// steps of each property) that the functions below walk. What they give is
// what the blueprint gives: the same value, or the same issues (code, path,
// message, source), in the same order, at most 100.

/** Where a value is: the keys and indexes from the root. */
export type Path = readonly (string | number)[];

/** Why a value was rejected, as an afora blueprint says it. */
export interface Issue {
	readonly message: string;
	readonly path: Path;
	readonly code:
		| "required"
		| "invalid_type"
		| "invalid_value"
		| "private_host"
		| "undeclared_key"
		| "too_few_items"
		| "too_many_items";
	/** Who rejected it: the property name, or `blueprint`. */
	readonly source: string;
}

/** The value handled, or every issue found; never both. */
export type ParseResult<Output> =
	| { readonly value: Output; readonly issues?: undefined }
	| { readonly issues: readonly Issue[]; readonly value?: undefined };

/** A value JSON can hold, as `JSON.parse` gives it. */
export type JsonValue =
	| null
	| boolean
	| number
	| string
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

/** A JSON Schema, of the keywords the generator lets through. */
export interface Schema {
	readonly type?: unknown;
	readonly required?: unknown;
	readonly properties?: unknown;
	readonly additionalProperties?: unknown;
	readonly items?: unknown;
	readonly allOf?: unknown;
	readonly anyOf?: unknown;
	readonly const?: unknown;
	readonly enum?: unknown;
	readonly [keyword: string]: unknown;
}

/** A step a property runs before its schema (`pre`) or after it (`post`). */
export type Step =
	| "trim"
	| "email"
	| "lower"
	| "phone"
	| "slug"
	| "ownerId"
	| "json"
	| "money"
	| {
			readonly step: "file";
			readonly types?: readonly string[];
			readonly maxBytes?: number;
	  };

/** A discriminated union at the root of a schema: one object per value of `key`. */
export interface Union {
	readonly key: string;
	/** The value of `key` in each variant, in their order. */
	readonly allowed: readonly unknown[];
	/** Where each variant is in `anyOf`, by the value of its key. */
	readonly at: readonly (readonly [unknown, number])[];
}

/** The fields of a blueprint, in their order. */
export type Fields = readonly (readonly [string, Node])[];

/** What a field is, and how a value of it is handled. */
export type Node =
	| {
			readonly kind: "property";
			/** The name of the property: the `source` of its issues. */
			readonly name: string;
			readonly optional?: boolean;
			readonly clearable?: boolean;
			readonly schema: Schema;
			/** What a value must be for `pre` to take it: the schema without its constraints. */
			readonly shape?: Schema;
			readonly pre?: Step;
			readonly post?: Step;
			/** After its steps, the value must be a URL of a public host. */
			readonly publicHosts?: true;
			readonly union?: Union;
	  }
	| {
			readonly kind: "blueprint";
			readonly fields: Fields;
			readonly optional?: boolean;
			readonly clearable?: boolean;
	  }
	| {
			readonly kind: "list";
			readonly item: Node;
			readonly minItems?: number;
			readonly maxItems?: number;
			readonly optional?: boolean;
			readonly clearable?: boolean;
	  }
	| {
			readonly kind: "variant";
			readonly key: string;
			/** The fields of each variant, by the value of `key` that names it. */
			readonly variants: readonly (readonly [string, Fields])[];
			readonly optional?: boolean;
			readonly clearable?: boolean;
	  };

/** The Standard Schema V1 of a validator: `validate` never throws. */
export interface StandardProps<Output> {
	readonly version: 1;
	readonly vendor: "afora";
	readonly validate: (value: unknown) => ParseResult<Output>;
	readonly types?: { readonly input: Output; readonly output: Output };
}

/** A validator: `safeParse` gives what the blueprint gives, and it is a Standard Schema. */
export interface Validator<Output> {
	safeParse(value: unknown): ParseResult<Output>;
	readonly "~standard": StandardProps<Output>;
}

/**
 * What a file property gives: the `File` or `Blob` it was given, typed
 * by what it is checked on, so that a client needs no DOM library.
 */
export interface FileLike {
	readonly size: number;
	readonly type: string;
}

// ------------------------------------------------------------- formats

const EMAIL =
	/^(?:[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*|"(?:[^"\\]|\\[\x20-\x7e])*")@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[(?:IPv6:[a-f0-9:]+|(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3})\])$/i;
const IPV4 =
	/^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6 =
	/^(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:)?[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)$/i;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DATE = /^(\d\d\d\d)-(\d\d)-(\d\d)$/;
const TIME = /^(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:([Zz])|([+-])(\d\d):(\d\d))?$/;
const DATE_TIME_SUFFIX =
	/^(?:\[!?(?:(?!\.{1,2}[/\]])[A-Za-z._][A-Za-z._0-9+-]{0,13}(?:\/(?!\.{1,2}[/\]])[A-Za-z._][A-Za-z._0-9+-]{0,13})*|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])\](?:\[!?[a-z_][a-z_0-9-]*=[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\])*|(?:\[!?[a-z_][a-z_0-9-]*=[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\])*)$/;
const DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** A calendar date, `YYYY-MM-DD` (RFC 3339). */
export function isDate(value: string): boolean {
	const matches = DATE.exec(value);
	if (!matches) return false;
	const year = +(matches[1] as string);
	const month = +(matches[2] as string);
	const day = +(matches[3] as string);
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	return (
		month >= 1 &&
		month <= 12 &&
		day >= 1 &&
		day <= (month === 2 && leap ? 29 : (DAYS[month] as number))
	);
}

/** A time with its offset or `Z` (RFC 3339), a leap second included. */
export function isTime(value: string): boolean {
	const matches = TIME.exec(value);
	if (!matches || (!matches[4] && !matches[5])) return false;
	const hour = +(matches[1] as string);
	const minute = +(matches[2] as string);
	const second = +(matches[3] as string);
	if (hour > 23 || minute > 59 || second > 60) return false;
	if (matches[5]) {
		if (+(matches[6] as string) > 23 || +(matches[7] as string) > 59) {
			return false;
		}
	}
	if (second < 60) return true;
	const sign = matches[5] === "-" ? -1 : 1;
	const total =
		hour * 60 + minute - sign * (+(matches[6] || 0) * 60 + +(matches[7] || 0));
	return ((total % 1440) + 1440) % 1440 === 1439;
}

/** A date and time (RFC 3339), with an optional RFC 9557 suffix. */
export function isDateTime(value: string): boolean {
	const index = value.indexOf("[");
	const dateTime = index === -1 ? value : value.slice(0, index);
	if (index !== -1 && !DATE_TIME_SUFFIX.test(value.slice(index))) return false;
	const parts = dateTime.split(/T/i);
	return (
		parts.length === 2 &&
		isDate(parts[0] as string) &&
		isTime(parts[1] as string)
	);
}

/** A URL the platform's `URL` parses. */
export function isUrl(value: string): boolean {
	return (
		globalThis as unknown as { URL: { canParse(value: string): boolean } }
	).URL.canParse(value);
}

/** The formats a schema may name, checked as TypeBox checks them. */
export const FORMATS: {
	readonly [format: string]: (value: string) => boolean;
} = {
	email: (value) => EMAIL.test(value),
	url: isUrl,
	ipv4: (value) => IPV4.test(value),
	ipv6: (value) => IPV6.test(value),
	uuid: (value) => UUID.test(value),
	date: isDate,
	time: isTime,
	"date-time": isDateTime,
};

// ------------------------------------------------------------- hosts

// What `Url.with({ hosts: "public" })` of @afora/core checks, copied from it
// (src/std/properties/public-host.ts).

/**
 * The IPv4 addresses that are not public, dotted: "this network" (0/8), private
 * (10/8, 172.16/12, 192.168/16), loopback (127/8), multicast and reserved
 * (224/4, 240/4), carrier-grade NAT (100.64/10), link-local, where clouds serve
 * metadata (169.254/16), protocol assignments (192.0.0/24), 6to4 relays
 * (192.88.99/24), benchmarking (198.18/15) and documentation (192.0.2/24,
 * 198.51.100/24, 203.0.113/24).
 */
const PRIVATE_IPV4 =
	/^((0|10|127|22[4-9]|2[34]\d|25[0-5])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.(0\.[02]\.|88\.99\.|168\.)|198\.(1[89]|51\.100)\.|203\.0\.113\.)/;

/**
 * The names that the text alone shows are not public: those under `localhost`,
 * `localdomain`, `local`, `internal`, `home.arpa` and `service.arpa`, kept for
 * private or local use, and under `svc`, `lan` and `corp`, which are no public
 * domains and which clusters and local networks use.
 */
const PRIVATE_NAME =
	/(\.(internal|local(host|domain)?|svc|lan|corp)|(^|\.)(home|service)\.arpa)$/;

/** Whether the 32 bits of an IPv4 address are those of a public one. */
const isPublicIpv4 = (high: number, low: number): boolean =>
	!PRIVATE_IPV4.test(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);

/** The eight groups of an IPv6 address as the URL parser writes it, without brackets. */
function groupsOf(address: string): number[] {
	const [head = "", tail] = address.split("::");
	const read = (part: string) =>
		part === ""
			? []
			: part.split(":").map((group) => Number.parseInt(group, 16));
	const start = read(head);
	if (tail === undefined) return start;
	const end = read(tail);
	return [...start, ...Array(8 - start.length - end.length).fill(0), ...end];
}

/**
 * Only global unicast (`2000::/3`) is public, and there neither the protocol
 * assignments (Teredo among them) nor documentation. An address that carries
 * an IPv4 one (mapped, translated, NAT64, 6to4, ISATAP) is as public as it.
 */
function isPublicIpv6(groups: readonly number[]): boolean {
	const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = groups;
	if (a === 0 && b === 0 && c === 0 && d === 0) {
		// ::ffff:a.b.c.d (mapped) and ::ffff:0:a.b.c.d (translated).
		const mapped = (e === 0 && f === 0xffff) || (e === 0xffff && f === 0);
		return mapped && isPublicIpv4(g, h);
	}
	// NAT64, with its well-known prefix 64:ff9b::/96.
	if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) {
		return isPublicIpv4(g, h);
	}
	if (a < 0x2000 || a > 0x3fff) return false;
	if (a === 0x2001 && (b < 0x200 || b === 0xdb8)) return false;
	if (a === 0x3fff && b < 0x1000) return false;
	if (a === 0x2002) return isPublicIpv4(b, c);
	if ((e === 0 || e === 0x200) && f === 0x5efe) return isPublicIpv4(g, h);
	return true;
}

/** `new URL(url).hostname`, of the platform's `URL`. */
const hostOf = (url: string): string =>
	new (
		globalThis as unknown as {
			URL: new (url: string) => { readonly hostname: string };
		}
	).URL(url).hostname;

/**
 * Whether the host of `url` is written as a public one. A URL without a host
 * (`mailto:`, `urn:`) is not: there is none to tell.
 */
export function isPublicHost(url: string): boolean {
	// The URL parser reads a backslash there as the start of the path; other
	// clients read it as part of the host.
	if (/^[^?#]*\\/.test(url)) return false;
	let host: string;
	try {
		host = hostOf(url);
		if (host === "") return false;
		// The host of a scheme such as `postgres:` is kept as written: read it
		// as that of a web address, which is what normalizes it.
		host = hostOf(`http://${host}`);
	} catch {
		return false;
	}
	if (host.startsWith("[")) return isPublicIpv6(groupsOf(host.slice(1, -1)));
	const bare = host.replace(/\.+$/, "");
	// The parser does not read an address before two dots as one: read again
	// without them.
	if (bare !== host) {
		if (bare === "") return false;
		try {
			host = hostOf(`http://${bare}`);
		} catch {
			return false;
		}
	}
	// Connection strings list several hosts with commas, any of them private.
	if (host.includes(",")) return false;
	if (/^[\d.]+$/.test(host)) return !PRIVATE_IPV4.test(host);
	// A name with no dot (`localhost`, `intranet`) is one of a local network.
	return host.includes(".") && !PRIVATE_NAME.test(host);
}

// ------------------------------------------------------------- toSlug

/** The characters `toSlug` replaces, by what they become (slugify 1.6.9, strict). */
const REPLACEMENTS: { readonly [to: string]: string } = {
	" ": "–-",
	"0": "٠۰",
	"1": "١۱",
	"2": "٢۲",
	"3": "Ξξ٣۳",
	"4": "٤۴",
	"5": "٥۵",
	"6": "٦۶",
	"7": "٧۷",
	"8": "Θθ٨۸",
	"9": "٩۹",
	a: "ªÀÁÂÃÄÅàáâãäåĀāĂăĄąΆΑάαАаԱءأاعىَაẠạẢảẤấẦầẨẩẪẫẬậẮắẰằẲẳẴẵẶặ",
	aa: "آ",
	ae: "ÆæӘә",
	an: "ً",
	and: "&",
	austral: "₳",
	b: "ΒβБбԲبბ",
	baht: "฿",
	bitcoin: "₿",
	c: "©ÇçĆćČčЋЦцћԾՑ",
	cedi: "₵",
	cent: "¢",
	ch: "ЧчՉچჩჭ",
	cruzeiro: "₢",
	currency: "¤",
	d: "ÐðĎďΔδДдԴՁدდ∂",
	delta: "∆",
	dh: "ض",
	dj: "ĐđЂђ",
	dollar: "$",
	dong: "₫",
	drachma: "₯",
	dz: "Џџძ",
	e: "ÈÉÊËèéêëĒēĖėĘęĚěƏəΈΕέεЕЭеэԵԷئِეẸẹẺẻẼẽẾếỀềỂểỄễỆệ",
	ecu: "₠",
	en: "ٍ",
	euro: "€",
	ev: "և",
	f: "ƒΦφФфՖفფ",
	"french franc": "₣",
	g: "ĞğĢģΓγГгҐґԳگგ",
	gh: "ҒғՂغღ",
	greater: ">",
	guarani: "₲",
	h: "ΉΗήηХхҺһՀةحهჰ",
	hryvnia: "₴",
	i: "ÌÍÎÏìíîïĨĩĪīĮįİıΊΐΙΪίιϊІИиіԻإიỈỉỊị",
	"indian rupee": "₹",
	infinity: "∞",
	j: "ЈЙйјՋجჯ",
	jh: "Ժ",
	k: "ĶķΚκКкԿكکკქ",
	"kazakhstani tenge": "₸",
	kh: "Ққخხ",
	kip: "₭",
	l: "ĻļĽľŁłΛλЛлԼلლ",
	la: "ﻻ",
	laa: "ﻵﻷ",
	lai: "ﻹ",
	less: "<",
	lira: "₤",
	lj: "ǈǉЉљ",
	love: "♥",
	m: "ΜμМмՄمმ",
	mill: "₥",
	n: "ÑñŃńŅņŇňΝνНнՆنნ",
	naira: "₦",
	"new shequel": "₪",
	ng: "Ңң",
	nj: "ǋǌЊњ",
	o: "ºÒÓÔÕÖØòóôõöøŌōŐőƠơ˚ΌΟοόОоՕოỌọỎỏỐốỒồỔổỖỗỘộỚớỜờỞởỠỡỢợ",
	oe: "ŒœӨө",
	on: "ٌ",
	or: "|",
	p: "ΠπПпՊՓپპ",
	penny: "₰",
	percent: "%",
	peseta: "₧",
	peso: "₱",
	pound: "£",
	ps: "Ψψ",
	q: "Քقყ",
	r: "®ŔŕŘřΡρРрՌՐرრ",
	rial: "﷼",
	rupee: "₨",
	"russian ruble": "₽",
	s: "ŚśŞşŠšȘșΣςσСсՍسصსṢṣ",
	sh: "ШЩшщՇشშ",
	sm: "℠",
	ss: "ßẞ",
	sum: "∑",
	t: "ŢţŤťȚțΤτТтԹՏتطთტ",
	th: "Þþثذ",
	tm: "™",
	ts: "ცწ",
	tugrik: "₮",
	"turkish lira": "₺",
	tw: "Ճ",
	u: "ÙÚÛÜùúûüŨũŪūŮůŰűŲųƯưУЪуъѝҰұؤُუỤụỦủỨứỪừỬửỮữỰự",
	ue: "Үү",
	v: "ВвՎვ",
	w: "ŴŵΏΩωώوẀẁẂẃẄẅ",
	won: "₩",
	x: "ΧχԽ",
	y: "ÝýÿŶŷŸΎΥΫΰυϋύЫыԸՅيیỲỳỴỵỶỷỸỹ",
	ya: "Яя",
	ye: "Єє",
	yen: "¥円",
	yi: "Її",
	yo: "Ёё",
	yu: "Юю",
	yuan: "元",
	z: "ŹźŻżŽžΖζЗзԶزظზ",
	zh: "Жжژჟ",
};

let replacements: Map<string, string> | undefined;

/**
 * `value` as a slug, as `Slug` of @afora/core makes it: `"Olá, Mundo & Cia"`
 * is `"ola-mundo-and-cia"`.
 */
export function toSlug(value: string): string {
	if (replacements === undefined) {
		replacements = new Map();
		for (const to of Object.keys(REPLACEMENTS)) {
			for (const char of REPLACEMENTS[to] as string) replacements.set(char, to);
		}
	}
	const normalized = value.normalize();
	let slug = "";
	for (let at = 0; at < normalized.length; at++) {
		const char = normalized.charAt(at);
		slug += replacements.get(char) ?? char;
	}
	return slug
		.replace(/[^A-Za-z0-9\s]+/g, "")
		.trim()
		.replace(/\s+/g, "-")
		.toLowerCase();
}

// ------------------------------------------------------------- schemas

/** One error of a schema, as TypeBox gives it. */
export interface SchemaError {
	readonly keyword: string;
	readonly instancePath: string;
	readonly params: SchemaErrorParams;
	readonly message: string;
}

/** What an error of a keyword carries, as TypeBox's `params`. */
export interface SchemaErrorParams {
	readonly additionalProperties?: readonly string[];
	readonly allowedValue?: unknown;
	readonly allowedValues?: readonly unknown[];
	readonly comparison?: string;
	readonly format?: string;
	readonly limit?: unknown;
	readonly multipleOf?: unknown;
	readonly pattern?: unknown;
	readonly requiredProperties?: readonly string[];
	readonly type?: unknown;
}

/** The most errors one schema reports, as TypeBox's `maxErrors`. */
const MAX_ERRORS = 8;

const isRecord = (value: unknown): value is { [key: string]: unknown } =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `value` is a number TypeBox checks numeric keywords on. */
const isNumeric = (value: unknown): value is number | bigint =>
	Number.isFinite(value) || typeof value === "bigint";

/** The message of an error, in TypeBox's English locale (`en_US`). */
export function messageOf(keyword: string, params: SchemaErrorParams): string {
	switch (keyword) {
		case "additionalProperties":
			return "must not have additional properties";
		case "anyOf":
			return "must match a schema in anyOf";
		case "boolean":
			return "schema is false";
		case "const":
			return "must be equal to constant";
		case "enum":
			return "must be equal to one of the allowed values";
		case "exclusiveMaximum":
		case "exclusiveMinimum":
		case "maximum":
		case "minimum":
			return `must be ${params.comparison} ${params.limit}`;
		case "format":
			return `must match format "${params.format}"`;
		case "maxItems":
			return `must not have more than ${params.limit} items`;
		case "maxLength":
			return `must not have more than ${params.limit} characters`;
		case "minItems":
			return `must not have fewer than ${params.limit} items`;
		case "minLength":
			return `must not have fewer than ${params.limit} characters`;
		case "multipleOf":
			return `must be multiple of ${params.multipleOf}`;
		case "pattern":
			return `must match pattern "${params.pattern}"`;
		case "required":
			return `must have required properties ${(params.requiredProperties ?? []).join(", ")}`;
		case "type":
			return typeof params.type === "string"
				? `must be ${params.type}`
				: `must be either ${(params.type as string[]).join(" or ")}`;
		default:
			return "an unknown validation error occurred";
	}
}

/** Adds an error unless `errors` is full; always `false`. */
function add(
	errors: SchemaError[],
	keyword: string,
	instancePath: string,
	params: SchemaErrorParams,
): false {
	if (errors.length < MAX_ERRORS) {
		errors.push({
			keyword,
			instancePath,
			params,
			message: messageOf(keyword, params),
		});
	}
	return false;
}

/** Whether `value` is of the JSON Schema type `type`. */
function isType(type: string, value: unknown): boolean {
	switch (type) {
		case "object":
			return isRecord(value);
		case "array":
			return Array.isArray(value);
		case "string":
			return typeof value === "string";
		case "number":
			return Number.isFinite(value);
		case "integer":
			return Number.isInteger(value);
		case "boolean":
			return typeof value === "boolean";
		case "null":
			return value === null;
		default:
			return true;
	}
}

/** The number of Unicode code points of `value`, as TypeBox counts them. */
function codePoints(value: string): number {
	let count = 0;
	let previous = 0;
	for (let index = 0; index < value.length; ) {
		const next = value.charCodeAt(index++) >> 10;
		count += +(((previous << 8) | next) !== 0x3637);
		previous = next;
	}
	return count;
}

const minLength = (value: string, limit: number) =>
	value.length >= limit << 1 ||
	(value.length >= limit && codePoints(value) >= limit);
const maxLength = (value: string, limit: number) =>
	value.length <= limit ||
	(value.length <= limit << 1 && codePoints(value) <= limit);

function isMultipleOf(dividend: number | bigint, divisor: number): boolean {
	if (typeof dividend === "bigint" || typeof divisor === "bigint") {
		return BigInt(dividend) % BigInt(divisor) === 0n;
	}
	const mod = dividend % divisor;
	if (Number.isInteger(dividend)) return mod === 0 || (1 / divisor) % 1 === 0;
	const rest = Math.abs(mod);
	return (
		Math.min(rest, Math.abs(divisor) - rest) <=
		Number.EPSILON * Math.abs(dividend)
	);
}

const isValueLike = (value: unknown) =>
	value === null ||
	value === undefined ||
	typeof value === "string" ||
	typeof value === "boolean" ||
	typeof value === "bigint" ||
	Number.isFinite(value);

function isDeepEqual(left: unknown, right: unknown): boolean {
	if (Array.isArray(left)) {
		return (
			Array.isArray(right) &&
			left.length === right.length &&
			left.every((_, index) => isDeepEqual(left[index], right[index]))
		);
	}
	if (typeof left === "object" && left !== null) {
		if (typeof right !== "object" || right === null) return false;
		const keys = Object.getOwnPropertyNames(left);
		return (
			keys.length === Object.getOwnPropertyNames(right).length &&
			keys.every((key) =>
				isDeepEqual(
					(left as { [key: string]: unknown })[key],
					(right as { [key: string]: unknown })[key],
				),
			)
		);
	}
	return left === right;
}

const isEqual = (value: unknown, expected: unknown) =>
	isValueLike(expected) ? value === expected : isDeepEqual(value, expected);

const patterns = new Map<string, RegExp>();

function patternOf(source: string): RegExp {
	let pattern = patterns.get(source);
	if (pattern === undefined) {
		pattern = new RegExp(source, "u");
		patterns.set(source, pattern);
	}
	return pattern;
}

/** A key as a segment of a JSON Pointer. */
const segmentOf = (key: string) =>
	key.replaceAll("~", "~0").replaceAll("/", "~1");

/** Whether `value` has `key`, as TypeBox asks it: inherited keys count, but for the three of a prototype. */
const hasKey = (value: object, key: string) =>
	key === "__proto__" || key === "constructor" || key === "prototype"
		? Object.hasOwn(value, key)
		: key in value;

/** Whether `required` holds every key of `properties`, and only those. */
const hasExactRequired = (
	properties: { readonly [key: string]: Schema },
	required: readonly string[],
) => {
	const keys = Object.keys(properties);
	return (
		keys.length === required.length &&
		keys.every((key) => required.includes(key))
	);
};

/**
 * Tells why `schema` rejects `value`, writing each error to `errors` as
 * TypeBox's `Errors` would (same errors, same order, same paths, at most
 * eight), and whether it accepts it. `compiled` asks it as TypeBox's
 * compiled `Check` does instead, which differs in one place: an object closed
 * to other keys whose keys are all required is accepted when it has as many
 * own keys as those, inherited keys or not.
 */
export function explain(
	schema: Schema,
	value: unknown,
	instancePath: string,
	errors: SchemaError[],
	compiled = false,
): boolean {
	if (errors.length >= MAX_ERRORS) return false;
	let accepted = true;
	const { type } = schema;
	if (type !== undefined) {
		const types = Array.isArray(type) ? (type as string[]) : [type as string];
		if (!types.some((name) => isType(name, value))) {
			accepted = add(errors, "type", instancePath, { type });
		}
	}

	if (isRecord(value)) {
		const required = schema.required as readonly string[] | undefined;
		if (required) {
			const missing = required.filter((key) => !hasKey(value, key));
			if (missing.length > 0) {
				accepted = add(errors, "required", instancePath, {
					requiredProperties: missing,
				});
			}
		}
		const properties = schema.properties as
			| { readonly [key: string]: Schema }
			| undefined;
		if (
			schema.additionalProperties === false &&
			compiled &&
			required &&
			properties &&
			hasExactRequired(properties, required)
		) {
			if (Object.getOwnPropertyNames(value).length !== required.length) {
				accepted = false;
			}
		} else if (schema.additionalProperties === false) {
			const undeclared: string[] = [];
			for (const key of Object.getOwnPropertyNames(value)) {
				if (properties && Object.hasOwn(properties, key)) continue;
				undeclared.push(key);
				add(errors, "boolean", `${instancePath}/${segmentOf(key)}`, {});
			}
			if (undeclared.length > 0) {
				accepted = add(errors, "additionalProperties", instancePath, {
					additionalProperties: undeclared,
				});
			}
		}
		if (properties) {
			for (const key of Object.keys(properties)) {
				if (!required?.includes(key) && value[key] === undefined) continue;
				if (!hasKey(value, key)) continue;
				const explained = explain(
					properties[key] as Schema,
					value[key],
					`${instancePath}/${segmentOf(key)}`,
					errors,
					compiled,
				);
				if (!explained) accepted = false;
			}
		}
	}

	if (Array.isArray(value)) {
		const items = schema.items as Schema | undefined;
		if (items) {
			// `forEach`, as TypeBox: the holes of an array are not items.
			value.forEach((item, index) => {
				if (
					!explain(items, item, `${instancePath}/${index}`, errors, compiled)
				) {
					accepted = false;
				}
			});
		}
		const { minItems: min, maxItems: max } = schema as {
			minItems?: number;
			maxItems?: number;
		};
		if (min !== undefined && !(value.length >= min)) {
			accepted = add(errors, "minItems", instancePath, { limit: min });
		}
		if (max !== undefined && !(value.length <= max)) {
			accepted = add(errors, "maxItems", instancePath, { limit: max });
		}
	}

	if (typeof value === "string") {
		const {
			minLength: min,
			maxLength: max,
			format,
			pattern,
		} = schema as {
			minLength?: number;
			maxLength?: number;
			format?: string;
			pattern?: string;
		};
		if (min !== undefined && !minLength(value, min)) {
			accepted = add(errors, "minLength", instancePath, { limit: min });
		}
		if (max !== undefined && !maxLength(value, max)) {
			accepted = add(errors, "maxLength", instancePath, { limit: max });
		}
		if (format !== undefined && !(FORMATS[format]?.(value) ?? true)) {
			accepted = add(errors, "format", instancePath, { format });
		}
		if (pattern !== undefined && !patternOf(pattern).test(value)) {
			accepted = add(errors, "pattern", instancePath, { pattern });
		}
	}

	if (isNumeric(value)) {
		const bounds = schema as {
			exclusiveMinimum?: number;
			exclusiveMaximum?: number;
			minimum?: number;
			maximum?: number;
			multipleOf?: number;
		};
		if (
			bounds.exclusiveMinimum !== undefined &&
			!(value > bounds.exclusiveMinimum)
		) {
			accepted = add(errors, "exclusiveMinimum", instancePath, {
				comparison: ">",
				limit: bounds.exclusiveMinimum,
			});
		}
		if (
			bounds.exclusiveMaximum !== undefined &&
			!(value < bounds.exclusiveMaximum)
		) {
			accepted = add(errors, "exclusiveMaximum", instancePath, {
				comparison: "<",
				limit: bounds.exclusiveMaximum,
			});
		}
		if (bounds.minimum !== undefined && !(value >= bounds.minimum)) {
			accepted = add(errors, "minimum", instancePath, {
				comparison: ">=",
				limit: bounds.minimum,
			});
		}
		if (bounds.maximum !== undefined && !(value <= bounds.maximum)) {
			accepted = add(errors, "maximum", instancePath, {
				comparison: "<=",
				limit: bounds.maximum,
			});
		}
		if (
			bounds.multipleOf !== undefined &&
			!isMultipleOf(value, bounds.multipleOf)
		) {
			accepted = add(errors, "multipleOf", instancePath, {
				multipleOf: bounds.multipleOf,
			});
		}
	}

	if (Object.hasOwn(schema, "const") && !isEqual(value, schema.const)) {
		accepted = add(errors, "const", instancePath, {
			allowedValue: schema.const,
		});
	}
	const options = schema.enum as readonly unknown[] | undefined;
	if (options && !options.some((option) => isEqual(value, option))) {
		accepted = add(errors, "enum", instancePath, { allowedValues: options });
	}

	// Each operand of `allOf` and `anyOf` has the limit to itself; what the
	// failed ones found is then added, up to the limit of the whole.
	const allOf = schema.allOf as readonly Schema[] | undefined;
	if (allOf) {
		const failed: SchemaError[][] = [];
		for (const operand of allOf) {
			const own: SchemaError[] = [];
			if (!explain(operand, value, instancePath, own, compiled)) {
				failed.push(own);
			}
		}
		if (failed.length > 0) {
			accepted = false;
			for (const own of failed) {
				for (const error of own) {
					if (errors.length < MAX_ERRORS) errors.push(error);
				}
			}
		}
	}
	const anyOf = schema.anyOf as readonly Schema[] | undefined;
	if (anyOf) {
		const failed: SchemaError[][] = [];
		let matched = false;
		for (const operand of anyOf) {
			const own: SchemaError[] = [];
			if (explain(operand, value, instancePath, own, compiled)) matched = true;
			else failed.push(own);
		}
		if (!matched) {
			for (const own of failed) {
				for (const error of own) {
					if (errors.length < MAX_ERRORS) errors.push(error);
				}
			}
			accepted = add(errors, "anyOf", instancePath, {});
		}
	}

	return accepted;
}

/** Whether `schema` accepts `value`. */
export function check(schema: Schema, value: unknown): boolean {
	return explain(schema, value, "", [], true);
}

/**
 * The errors of `value`, which `schema` rejects, as the property of
 * @afora/core tells them: those of TypeBox, but for a discriminated union
 * given an object, told by the variant its key names, or by the one error of
 * a key that names none.
 */
export function errorsOf(
	schema: Schema,
	union: Union | undefined,
	value: unknown,
): readonly SchemaError[] {
	if (union && isRecord(value)) {
		const found = union.at.find(([literal]) => literal === value[union.key]);
		if (found) {
			const errors: SchemaError[] = [];
			explain(
				(schema.anyOf as readonly Schema[])[found[1]] as Schema,
				value,
				"",
				errors,
			);
			if (errors.length > 0) return errors;
		} else {
			const errors: SchemaError[] = [];
			add(errors, "enum", `/${segmentOf(union.key)}`, {
				allowedValues: union.allowed,
			});
			return errors;
		}
	}
	const errors: SchemaError[] = [];
	explain(schema, value, "", errors);
	return errors;
}

// ------------------------------------------------------------- steps

const UUID_ANY_CASE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How deep JSON is read, as @afora/core reads it. */
const MAX_JSON_DEPTH = 1000;

/** Why `value` is not JSON, and where; `undefined` when it is. */
function notJson(
	value: unknown,
): { readonly path: Path; readonly message: string } | undefined {
	const ancestors = new Set<object>();
	const path: (string | number)[] = [];
	const at = (message: string) => ({ path: [...path], message });

	function walk(
		item: unknown,
		depth: number,
	): { readonly path: Path; readonly message: string } | undefined {
		if (item === null) return undefined;
		switch (typeof item) {
			case "string":
			case "boolean":
				return undefined;
			case "number":
				return Number.isFinite(item) ? undefined : at(`is not JSON (${item})`);
			case "object":
				break;
			default:
				return at(`is not JSON (${typeof item})`);
		}
		if (ancestors.has(item)) return at("is circular");
		if (depth >= MAX_JSON_DEPTH) return at("is nested too deeply");
		if (Array.isArray(item)) {
			ancestors.add(item);
			for (let index = 0; index < item.length; index++) {
				path.push(index);
				const found = walk(item[index], depth + 1);
				path.pop();
				if (found) return found;
			}
			ancestors.delete(item);
			return undefined;
		}
		const prototype = Object.getPrototypeOf(item);
		if (prototype !== Object.prototype && prototype !== null) {
			return at(
				`is not JSON (an instance of ${prototype?.constructor?.name ?? "a class"})`,
			);
		}
		ancestors.add(item);
		for (const key in item) {
			if (!Object.hasOwn(item, key)) continue;
			path.push(key);
			const found = walk((item as { [key: string]: unknown })[key], depth + 1);
			path.pop();
			if (found) return found;
		}
		ancestors.delete(item);
		return undefined;
	}

	return walk(value, 0);
}

/** The media type `type` without its parameters, in lower case. */
const essenceOf = (type: string) =>
	type.split(";", 1)[0]?.trim().toLowerCase() ?? "";

/** Whether the media type `type` is one of `accepted`; `image/*` takes any image but SVG. */
function acceptsType(accepted: readonly string[], type: string): boolean {
	const essence = essenceOf(type);
	return accepted.some((pattern) => {
		const wanted = essenceOf(pattern);
		return wanted.endsWith("/*")
			? essence.startsWith(wanted.slice(0, -1)) && essence !== "image/svg+xml"
			: essence === wanted;
	});
}

/** Runs `step` on `value`; throws an `Error` whose message is the issue's for a value it rejects. */
function runStep(step: Step, value: unknown): unknown {
	if (typeof step === "object") {
		const Blob = (globalThis as { Blob?: abstract new () => object }).Blob;
		if (typeof Blob !== "function" || !(value instanceof Blob)) {
			throw new Error("Expected a file");
		}
		const file = value as { readonly type: string; readonly size: number };
		if (step.types && !acceptsType(step.types, file.type)) {
			const type = essenceOf(file.type);
			throw new Error(
				`Expected a file of type ${step.types.join(", ")}, not ${type === "" ? "a file of unknown type" : `"${type}"`}`,
			);
		}
		if (step.maxBytes !== undefined && file.size > step.maxBytes) {
			throw new Error(
				`Expected a file of at most ${step.maxBytes} bytes, not ${file.size} bytes`,
			);
		}
		return value;
	}
	switch (step) {
		case "trim":
			return (value as string).trim();
		case "email":
			return (value as string).trim().toLowerCase();
		case "lower":
			return (value as string).toLowerCase();
		case "phone":
			return (value as string).replace(/[\s().-]/g, "");
		case "slug":
			return toSlug(value as string);
		case "ownerId":
			return typeof value === "string" && UUID_ANY_CASE.test(value)
				? value.toLowerCase()
				: value;
		case "json": {
			const found = notJson(value);
			if (found) {
				throw new Error(
					`${found.path.length === 0 ? "" : `/${found.path.join("/")}: `}${found.message}`,
				);
			}
			return value;
		}
		case "money":
			// -0 is an integer, and would show as "-0.00" once formatted.
			if (typeof value === "number") return value + 0;
			return Object.is((value as { amount: unknown }).amount, -0)
				? { ...(value as object), amount: 0 }
				: value;
	}
}

// ------------------------------------------------------------- parse

/** The most issues a parse collects, as @afora/core. */
const MAX_ISSUES = 100;

/** What a field gives for a value it rejects, its issues being in the run. */
const REJECTED: unique symbol = Symbol("rejected");

/** One parse: who parses, and the issues found so far. */
interface Run {
	readonly source: string;
	readonly issues: Issue[];
}

const full = (run: Run) => run.issues.length >= MAX_ISSUES;

function reject(
	run: Run,
	code: Issue["code"],
	message: string,
	path: Path,
	source = run.source,
): typeof REJECTED {
	run.issues.push({ code, message, path, source });
	return REJECTED;
}

/** The segments of a JSON Pointer, numeric ones as numbers. */
function segmentsOf(pointer: string): (string | number)[] {
	return pointer
		.slice(1)
		.split("/")
		.map((segment) => {
			const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
			return /^(0|[1-9]\d*)$/.test(key) ? Number(key) : key;
		});
}

/** Rejects `value`, which the schema of `node` rejects, with an issue for each of its errors. */
function mismatch(
	node: Extract<Node, { kind: "property" }>,
	value: unknown,
	path: Path,
	run: Run,
): typeof REJECTED {
	const errors = errorsOf(node.schema, node.union, value);
	if (errors.length === 0) {
		return reject(run, "invalid_value", "is invalid", path, node.name);
	}
	for (const { message, instancePath } of errors) {
		run.issues.push({
			message,
			path: instancePath === "" ? path : [...path, ...segmentsOf(instancePath)],
			code: "invalid_value",
			source: node.name,
		});
	}
	return REJECTED;
}

function propertyAt(
	node: Extract<Node, { kind: "property" }>,
	value: unknown,
	path: Path,
	run: Run,
): unknown {
	if (value === undefined) {
		return node.optional
			? value
			: reject(run, "required", "is required", path, node.name);
	}
	try {
		if (node.pre !== undefined) {
			// A step expects the schema's types, unless it takes any value.
			if (node.shape && !check(node.shape, value)) {
				return mismatch(node, value, path, run);
			}
			value = runStep(node.pre, value);
		}
		if (!check(node.schema, value)) return mismatch(node, value, path, run);
		if (node.post !== undefined) value = runStep(node.post, value);
		if (node.publicHosts && !isPublicHost(value as string)) {
			return reject(
				run,
				"private_host",
				"must have a public host",
				path,
				node.name,
			);
		}
		return value;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return reject(
			run,
			"invalid_value",
			message === "" ? "is invalid" : message,
			path,
			node.name,
		);
	}
}

const OBJECT_PROTOTYPE = Object.prototype as unknown as {
	[key: string]: unknown;
};

/**
 * `source[name]`, or `undefined` when it is only inherited from
 * `Object.prototype` (a key added to it is not a value of the input).
 */
function valueAt(source: { [key: string]: unknown }, name: string): unknown {
	const item = source[name];
	return item !== undefined &&
		item === OBJECT_PROTOTYPE[name] &&
		!Object.hasOwn(source, name)
		? undefined
		: item;
}

/** `list[index]`, or `undefined` for a hole. */
function itemAt(list: readonly unknown[], index: number): unknown {
	const item = list[index];
	return item !== undefined &&
		item === ([] as unknown[])[index] &&
		!Object.hasOwn(list, index)
		? undefined
		: item;
}

/**
 * The value of a blueprint of `fields`: each key it does not declare is an
 * issue, then each field is handled, in order. With `tag`, the value is a
 * variant, whose key is kept first, as it is.
 */
function fieldsAt(
	fields: Fields,
	value: unknown,
	path: Path,
	run: Run,
	tag?: string,
): unknown {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return reject(run, "invalid_type", "must be an object", path);
	}
	const source = value as { [key: string]: unknown };
	let rejected = false;
	const keys = Object.keys(source);
	for (let index = 0; index < keys.length; index++) {
		const name = keys[index] as string;
		if (
			name === fields[index]?.[0] ||
			name === tag ||
			fields.some(([declared]) => declared === name)
		) {
			continue;
		}
		rejected = true;
		reject(run, "undeclared_key", "is not declared", [...path, name]);
		if (full(run)) return REJECTED;
	}
	const handled: { [key: string]: unknown } =
		tag === undefined ? {} : { [tag]: valueAt(source, tag) };
	for (const [name, node] of fields) {
		const item = fieldAt(node, valueAt(source, name), [...path, name], run);
		if (item === REJECTED) {
			rejected = true;
			if (full(run)) return REJECTED;
		} else if (item !== undefined) handled[name] = item;
	}
	return rejected ? REJECTED : handled;
}

function fieldAt(node: Node, value: unknown, path: Path, run: Run): unknown {
	if (value === null && node.clearable) return value;
	if (node.kind === "property") return propertyAt(node, value, path, run);
	if (value === undefined) {
		return node.optional ? value : reject(run, "required", "is required", path);
	}
	if (node.kind === "blueprint") return fieldsAt(node.fields, value, path, run);
	if (node.kind === "list") {
		if (!Array.isArray(value)) {
			return reject(run, "invalid_type", "must be an array", path);
		}
		const { minItems, maxItems } = node;
		let rejected = false;
		if (minItems !== undefined && value.length < minItems) {
			rejected = true;
			reject(
				run,
				"too_few_items",
				`must have at least ${minItems} items`,
				path,
			);
		}
		if (maxItems !== undefined && value.length > maxItems) {
			rejected = true;
			reject(
				run,
				"too_many_items",
				`must have at most ${maxItems} items`,
				path,
			);
		}
		const items: unknown[] = [];
		for (let index = 0; index < value.length; index++) {
			const item = fieldAt(
				node.item,
				itemAt(value, index),
				[...path, index],
				run,
			);
			if (item === REJECTED) {
				rejected = true;
				if (full(run)) break;
			} else items.push(item);
		}
		return rejected ? REJECTED : items;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return reject(run, "invalid_type", "must be an object", path);
	}
	const tag = valueAt(value as { [key: string]: unknown }, node.key);
	const fields =
		typeof tag === "string"
			? node.variants.find(([name]) => name === tag)?.[1]
			: undefined;
	if (fields === undefined) {
		return reject(
			run,
			"invalid_value",
			"must be equal to one of the allowed values",
			[...path, node.key],
		);
	}
	return fieldsAt(fields, value, path, run, node.key);
}

/** Handles `value` as `node` does at the root: the value, or at most 100 issues. */
export function parse<Output>(node: Node, value: unknown): ParseResult<Output> {
	// Who a structural issue names: what was asked to parse, as @afora/core says it.
	const source =
		node.kind === "list" || node.kind === "variant" ? node.kind : "blueprint";
	const run: Run = { source, issues: [] };
	const handled =
		node.kind === "blueprint"
			? fieldsAt(node.fields, value, [], run)
			: fieldAt(node, value, [], run);
	if (handled !== REJECTED) return { value: handled as Output };
	return { issues: run.issues.slice(0, MAX_ISSUES) };
}

/** The validator of `node`: `safeParse`, and `~standard` (Standard Schema V1, vendor `"afora"`). */
export function validatorOf<Output>(node: Node): Validator<Output> {
	const safeParse = (value: unknown) => parse<Output>(node, value);
	return Object.freeze({
		safeParse,
		"~standard": Object.freeze({
			version: 1 as const,
			vendor: "afora" as const,
			validate: safeParse,
		}),
	});
}

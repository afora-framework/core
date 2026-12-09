/*! The character map of `toSlug` is ported from slugify 1.6.9, Copyright (c) Simeon Velichkov <simeonvelichkov@gmail.com>, MIT License; its full text is in THIRD_PARTY_NOTICES of @afora/core and at https://github.com/simov/slugify/blob/master/LICENSE */

/**
 * The characters `toSlug` replaces, by what they become: the character map
 * of slugify 1.6.9, reduced to what `slugify(value, { lower: true, strict:
 * true, trim: true })` keeps of it. In strict mode only ASCII letters,
 * digits and spaces are left, so `"©": "(c)"` is `"c"`, an entry that would
 * be removed anyway (`"‘": "'"`) is dropped, and a dash (`-`, `–`), which
 * slugify turns into the separator, is a space.
 */
const REPLACEMENTS: Readonly<Record<string, string>> = {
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

/** The map of each character to what it becomes, made on the first slug. */
function replacementsOf(): Map<string, string> {
	if (replacements === undefined) {
		replacements = new Map();
		for (const [to, from] of Object.entries(REPLACEMENTS)) {
			for (const char of from) replacements.set(char, to);
		}
	}
	return replacements;
}

/**
 * `value` as a slug, exactly as `slugify(value, { lower: true, strict: true,
 * trim: true })` (slugify 1.6.9) makes it: normalized (NFC), each character
 * replaced by the character map of slugify, everything but ASCII letters,
 * digits and white space removed, trimmed, each run of white space made a
 * `-`, and lowercased. `"Olá, Mundo & Cia"` is `"ola-mundo-and-cia"`.
 * @internal
 */
export function toSlug(value: string): string {
	const map = replacementsOf();
	const normalized = value.normalize();
	let slug = "";
	// By UTF-16 code unit, as slugify reads it: a character outside the BMP
	// is two halves, neither in the map, and both removed.
	for (let at = 0; at < normalized.length; at++) {
		const char = normalized.charAt(at);
		slug += map.get(char) ?? char;
	}
	return slug
		.replace(/[^A-Za-z0-9\s]+/g, "")
		.trim()
		.replace(/\s+/g, "-")
		.toLowerCase();
}

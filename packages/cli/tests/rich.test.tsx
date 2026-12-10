import { describe, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import { en, pt } from "../src/i18n";
import { AGENT_HINTS } from "../src/interface";
import { Live, Select } from "../src/ui/rich";
import { painter, strip } from "../src/ui/theme";

const paint = painter(3);
const tick = (ms = 40) => new Promise((done) => setTimeout(done, ms));
/** Every frame drawn so far, without colors: once a screen exits, the last frame is empty. */
const framesOf = (screen: { frames: string[] }) => screen.frames.map(strip);
const DOWN = "\u001B[B";
const UP = "\u001B[A";
const ESCAPE = "\u001B";

const agents = Object.entries(AGENT_HINTS).map(([value, hint]) => ({
	value,
	label: value,
	hint,
}));

function selectOf(m = en) {
	let answer: string | undefined | null = null;
	const screen = render(
		<Select
			paint={paint}
			m={m}
			title={m.whichAgent}
			choices={agents}
			onDone={(value) => {
				answer = value;
			}}
		/>,
	);
	return { screen, answer: () => answer };
}

describe("the select of init (#319)", () => {
	test("arrows move the pointer and enter chooses, leaving the question and the answer (#319)", async () => {
		const { screen, answer } = selectOf();
		await tick();
		const frame = strip(screen.lastFrame() ?? "");
		expect(frame).toContain("? Which agent do you use?");
		expect(frame).toContain("❯ claude");
		expect(frame).toContain(".cursor/mcp.json · .cursor/rules/afora.mdc");
		expect(frame).toContain("↑↓ move");
		screen.stdin.write(DOWN);
		await tick();
		expect(strip(screen.lastFrame() ?? "")).toContain("❯ agents");
		screen.stdin.write(DOWN);
		screen.stdin.write(UP);
		await tick();
		screen.stdin.write("\r");
		await tick();
		expect(framesOf(screen).join("\n")).toContain(
			"✔ Which agent do you use? agents",
		);
		expect(answer()).toBe("agents");
		screen.unmount();
	});

	test("typing filters the choices, and esc cancels (#319)", async () => {
		const { screen, answer } = selectOf();
		await tick();
		screen.stdin.write("cur");
		await tick();
		const frame = strip(screen.lastFrame() ?? "");
		expect(frame).toContain("❯ cursor");
		expect(frame).not.toContain("claude");
		screen.stdin.write("zz");
		await tick();
		expect(strip(screen.lastFrame() ?? "")).toContain("nothing matches");
		screen.stdin.write(ESCAPE);
		await tick(200);
		expect(framesOf(screen).join("\n")).toContain("cancelled");
		expect(answer()).toBeUndefined();
		screen.unmount();
	});

	test("the select speaks Portuguese (#319)", async () => {
		const { screen } = selectOf(pt);
		await tick();
		const frame = strip(screen.lastFrame() ?? "");
		expect(frame).toContain("Qual agente você usa?");
		expect(frame).toContain("↑↓ mover");
		screen.unmount();
	});
});

describe("a live screen (#319)", () => {
	test("redraws its frame while it waits, then leaves the last frame (#319)", async () => {
		let finish!: () => void;
		const until = new Promise<void>((done) => {
			finish = done;
		});
		const screen = render(
			<Live
				frame={(_tick, ms) =>
					ms === Number.POSITIVE_INFINITY ? ["done"] : ["working"]
				}
				until={until}
			/>,
		);
		await tick();
		expect(strip(screen.lastFrame() ?? "")).toBe("working");
		finish();
		await tick();
		expect(framesOf(screen)).toContain("done");
		screen.unmount();
	});
});

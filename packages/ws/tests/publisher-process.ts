/** Another process of the application: publishes on a hub of its own, and ends. */
import { redisHub } from "../src/redis";
import { realtime } from "./fixture";
import { bunRedis } from "./recipes/bun-redis";

const [url, channel, count] = process.argv.slice(2) as [string, string, string];
const client = bunRedis(url);
const { endpoint } = realtime({}, "feed", redisHub({ client, channel }));
for (let index = 0; index < Number(count); index++) {
	const reply = await endpoint.handle({
		op: "Posts.create",
		input: { title: `post ${index}` },
	});
	if (!("value" in reply)) throw new Error(JSON.stringify(reply));
}
client.close();

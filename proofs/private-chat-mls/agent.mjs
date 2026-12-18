import { endpoint } from "./endpoint.mjs";

const agent = await endpoint("agent-runtime", process.argv[2], {
  publicKey: process.argv[3] === "--unguarded-control" ? null : process.argv[3],
  unguardedControl: process.argv[3] === "--unguarded-control",
});
process.on("message", async ({ method, args }) => {
  try {
    process.send({ value: await agent[method](...args) });
  } catch (error) {
    process.send({ error: error.message });
  }
});

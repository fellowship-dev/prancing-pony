import { endpoint } from "./endpoint.mjs";

const agent = await endpoint("agent-runtime");
process.on("message", async ({ method, args }) => {
  try {
    process.send({ value: await agent[method](...args) });
  } catch (error) {
    process.send({ error: error.message });
  }
});

export const east = "https://review-east.pony.test";

export default {
  async fetch(request, env) {
    const { pathname, search } = new URL(request.url);
    if (pathname === "/__walk/invite" && request.method === "POST") {
      const { method, args } = await request.json();
      switch (method) {
        case "consume": return Response.json(await env.INVITES.consume(...args));
        case "consumeRoom": return Response.json(await env.INVITES.consumeRoom(...args));
        case "resume": return Response.json(await env.INVITES.resume(...args));
        case "resumeRoom": return Response.json(await env.INVITES.resumeRoom(...args));
        default: return new Response(null, { status: 404 });
      }
    }
    return env.INN.fetch(new Request(east + pathname + search, request));
  },
};

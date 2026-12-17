import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";

export function relay(directory) {
  return createServer(async (request, response) => {
    const match = /^\/frames\/([0-9]+)$/.exec(request.url);
    if (!match) return response.writeHead(404).end();
    const path = join(directory, match[1] + ".mls");
    try {
      if (request.method === "POST") {
        await writeFile(path, await buffer(request), { flag: "wx" });
        response.writeHead(201).end();
      } else if (request.method === "GET") {
        const frame = await readFile(path);
        response.writeHead(200, { "content-type": "application/octet-stream" }).end(frame);
      } else {
        response.writeHead(405).end();
      }
    } catch (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : error.code === "EEXIST" ? 409 : 500).end();
    }
  });
}

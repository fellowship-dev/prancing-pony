import { readFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { bytesToBase64, contentTypes, decode, mlsMessageDecoder, wireformats } from "ts-mls";

function canAppend(body, current) {
  const frame = decode(mlsMessageDecoder, body);
  if (!frame) return false;
  if (frame.wireformat !== wireformats.mls_private_message ||
      frame.privateMessage.contentType !== contentTypes.application) return true;
  const { groupId, epoch } = frame.privateMessage;
  return current?.group === bytesToBase64(groupId) && current.epoch === String(epoch);
}

export function relay(directory, checkpoint) {
  return createServer(async (request, response) => {
    const match = /^\/frames\/([0-9]+)$/.exec(request.url);
    if (!match) return response.writeHead(404).end();
    const path = join(directory, match[1] + ".mls");
    try {
      if (request.method === "POST") {
        const body = await buffer(request);
        if (checkpoint && !canAppend(body, checkpoint())) {
          return response.writeHead(409).end("Stale application epoch");
        }
        // The fixture authority and relay share an event loop. No yield between check and append.
        writeFileSync(path, body, { flag: "wx" });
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

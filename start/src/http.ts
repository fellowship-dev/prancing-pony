export type Fields = Record<string, unknown>;

export class Refused extends Error {
  readonly status: number;
  readonly extra: Fields;

  constructor(status: number, message: string, extra: Fields = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export const WRITE_TO_US = "write to hello@prancingpony.chat";

export const answer = (status: number, body: Fields): Response => Response.json(body, { status, headers: { "cache-control": "no-store" } });

const JSON_BODY = /^application\/json\s*(;|$)/i;

export async function bodyOf(request: Request): Promise<Fields> {
  if (!JSON_BODY.test(request.headers.get("content-type") || "")) throw new Refused(415, "Send JSON, with content-type: application/json.");
  try {
    const read: unknown = await request.json();
    return read && typeof read === "object" && !Array.isArray(read) ? (read as Fields) : {};
  } catch {
    return {};
  }
}

export const textIn = (body: Fields, field: string): string => {
  const given = body[field];
  return typeof given === "string" ? given.trim() : "";
};

export const bearerOf = (request: Request): string => (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();

export async function readJson(response: Response): Promise<Fields> {
  try {
    const read: unknown = await response.json();
    return read && typeof read === "object" ? (read as Fields) : {};
  } catch {
    return {};
  }
}

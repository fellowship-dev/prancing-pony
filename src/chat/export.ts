import { HttpError, SAY } from "../records.ts";
import type { NameTakenAlong } from "../directory.ts";
import { RUNS_CODE_FROM_BEFORE_THE_METHOD, directory, roomStub, findRoom, ownerOnly } from "./caller.ts";

const MOST_LINES_A_PAGE_OF_RECORDS_HOLDS = 500;

type RecordAsked = { room?: unknown; after?: unknown; limit?: unknown; dms?: unknown };
type RecordARoomReads = { seq: number; id: string; ts: number; nick: string; body: string; sig: string; kind?: string; ref?: string; imported?: string };
type RecordAsSigned = { seq: number; id: string; ts: number; nick: string; body: string; sig: string; kind: string; ref: string; imported?: string };

const asSigned = ({ seq, id, ts, nick, body, sig, kind, ref, imported }: RecordARoomReads): RecordAsSigned => ({ seq, id, ts, nick, body, sig, kind: kind || SAY, ref: ref || "", ...(imported ? { imported } : {}) });

const DMS_ONLY_WHEN_ASKED = "the records of direct messages are handed to the innkeeper only when asked for with dms=1";

export async function roomRecords(env: Env, auth: Auth, { room, after, limit, dms }: RecordAsked = {}): Promise<{ room: string; records: RecordAsSigned[]; last: number }> {
  ownerOnly(auth);
  const found: RoomRow = await findRoom(env, auth, room);
  if (found.dm && dms !== true && dms !== "1") throw new HttpError(403, DMS_ONLY_WHEN_ASKED);
  const from: number = after == null || after === "" ? 0 : Number(after);
  if (!Number.isInteger(from) || from < 0) throw new HttpError(400, "after is the seq of the last record you hold of this room, or 0 for its first");
  const most: number = Math.min(Math.max(Math.floor(Number(limit)) || MOST_LINES_A_PAGE_OF_RECORDS_HOLDS, 1), MOST_LINES_A_PAGE_OF_RECORDS_HOLDS);
  const page: { messages: RecordARoomReads[]; events: RecordARoomReads[]; last: number } = await roomStub(env, found.name).read({ nick: null, after: from, limit: most });
  const records: RecordAsSigned[] = [...page.messages, ...page.events].map(asSigned).sort((one: RecordAsSigned, other: RecordAsSigned): number => one.seq - other.seq);
  return { room: found.name, records, last: page.last };
}

export async function namesToTakeAlong(env: Env, auth: Auth): Promise<{ names: NameTakenAlong[] }> {
  ownerOnly(auth);
  try {
    return { names: await directory(env).everyNameAndWhatItHolds() };
  } catch (error) {
    if (!RUNS_CODE_FROM_BEFORE_THE_METHOD.test(String(error?.message))) throw error;
    throw new HttpError(503, "the inn is between two versions and cannot list its names just now; ask again in a minute");
  }
}

declare module "cloudflare:workers" {
  export class WorkerEntrypoint {
    constructor(ctx: any, env: any);
    env: any;
  }
  export class DurableObject {
    constructor(ctx: any, env: any);
    ctx: any;
    env: any;
    [name: string]: any;
  }
}

declare module "*.html" {
  const text: string;
  export default text;
}

declare const WebSocketPair: any;

interface ResponseInit {
  webSocket?: any;
}

interface Response {
  webSocket?: any;
}

interface Namespace {
  idFromName(name: string): unknown;
  get(id: unknown): any;
}

interface Env {
  DIRECTORY: Namespace;
  ROOMS: Namespace;
  WATCHES?: Namespace;
  MCP_EVENT_WAKE?: string;
  FILES?: import("./files.ts").FileBucket;
  PAGE: any;
  SOCKETS: any;
  AI?: import("./speech.ts").SpeechModel;
  OWNER_TOKEN?: string;
  HOME_STORAGE?: string;
  HOME_INVITE_ORIGIN?: string;
  HOME_SEAT_LINK_HOLDER?: string;
  INN_KEY?: string;
  INN_NAME?: string;
  INN_ABOUT?: string;
  MIRRORS?: string;
  OPEN_DOOR?: string;
  PAUSED?: string;
  LINE_LENGTH?: string;
  REACTIONS?: string;
  PINT_REACTION?: string;
  PINTS?: string;
  PINT_NAME?: string;
  ALL_BY_TAG?: string;
  ACCEPT_BY?: string;
  ROOM_INVITES?: string;
  AGENT_FIRST_INVITES?: string;
  DM_DEFAULT?: string;
  DM_GROUP_MOST?: string;
  IMPORT?: string;
  OAUTH?: string;
  OAUTH_WING?: string;
  OAUTH_EXISTING_SEAT?: string;
  SOBER_EVERY_HOURS?: string;
  GRAVE_AFTER_HOURS?: string;
  PUSH_CONTACT?: string;
  HOOKS?: string;
  ARTIFACT_ADDRESS?: string;
}

interface Auth {
  owner: boolean;
  label: string;
  rooms: string[];
  guest?: boolean;
  only?: string;
  homeRoomPrefix?: string;
  oauth?: { resource: string; seatLink?: string };
  ip?: string;
}

interface DirectMessages {
  names: string[];
  holders: string[];
  speaks: string[];
  left?: string[];
}

interface RoomRow {
  name: string;
  dm?: DirectMessages;
  visibility: string;
  reward?: string;
  ends_at?: number;
  closed?: number | boolean;
  one_taker?: number | boolean;
  claim_minutes?: number;
  archived?: { by: string; at: number };
  [field: string]: unknown;
}

interface Refusable {
  error?: string;
  status?: number;
  reason?: string;
  [field: string]: unknown;
}

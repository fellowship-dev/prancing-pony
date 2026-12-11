import { apiAt, handAt, meetInnAt, type Door, type Manifest, type Pins } from "./api.ts";

export interface Page {
  door(): Door;
  pins: Pins;
  me(): { as: string } | null;
  current(): string | null;
  lastSeq(): number;
  inAGroupDm(): boolean;
  arrive(line: unknown): void;
  applyReaction(reaction: unknown): void;
}

interface Heard {
  type?: unknown;
  message?: unknown;
}

interface Happening {
  kind?: unknown;
  on?: unknown;
}

interface News {
  messages: unknown[];
  last?: number;
  events?: Happening[];
}

interface Catching {
  name: string;
  held: unknown[];
  again: boolean;
}

const SOCKET_TRIES_BEFORE_PLAIN_READS = 3;
const RECONNECTING = "Reconnecting…", OFFLINE = "You seem to be offline…", NOT_LIVE = "No live connection: new lines show every two minutes, or when you send.";
const status = (): HTMLElement => document.getElementById("status")!;
const shut = (ws: WebSocket | null) => { if (ws) { ws.onclose = null; ws.close(); } };

export class Link {
  sockets = true;
  watch = 0;
  retry = 0;
  heardTo = 0;
  socket: WebSocket | null = null;
  socketTried: WebSocket | null = null;
  catching: Catching | null = null;
  readAgain = 0;
  readAgainEveryMs = 120000;
  socketTriedAgainEveryMs = 5 * 60 * 1000;
  socketTriedNoSoonerThanMs = 15000;
  socketTriedAt = 0;
  socketDue = false;
  private readonly hereInFlight = new Set<Promise<void>>();
  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    addEventListener("online", () => {
      status().textContent = RECONNECTING;
      const current = this.page.current();
      if (current && this.page.me()) { this.retry = 0; this.connect(current); this.socketAgain(); }
    });
    addEventListener("offline", () => { status().textContent = OFFLINE; status().hidden = false; });
  }

  api = <T>(method: string, path: string, body?: unknown): Promise<T> => apiAt<T>(this.page.door(), method, path, body);

  hand = <T>(path: string, bytes: BodyInit, type?: string, method?: string): Promise<T> => handAt<T>(this.page.door(), path, bytes, type, method);

  meetInn = (): Promise<Manifest> => meetInnAt(this.page.door().base, this.page.pins);

  withMe = (path: string): string => {
    const me = this.page.me();
    return path + (me && me.as ? (path.includes("?") ? "&" : "?") + "as=" + encodeURIComponent(me.as) : "");
  };

  reading = (): string => (document.hidden ? "" : "&as=" + encodeURIComponent(this.page.me()!.as));

  read = <T>(path: string): Promise<T> => {
    const as = this.reading(), asked = this.api<T>("GET", path + as);
    return as ? this.keptHere(asked) : asked;
  };

  postHere = <T>(path: string, body: unknown): Promise<T> => this.keptHere(this.api<T>("POST", path, body));

  stepOut = (): void => {
    if (this.page.inAGroupDm()) return;
    const room = String(this.page.current()), as = this.page.me()!.as;
    this.leave(room, as);
    if (this.hereInFlight.size) Promise.all(this.hereInFlight).then(() => { if (document.hidden) this.leave(room, as); });
  };

  private keptHere<T>(asked: Promise<T>): Promise<T> {
    const settled = asked.then(() => {}, () => {});
    this.hereInFlight.add(settled);
    settled.then(() => this.hereInFlight.delete(settled));
    return asked;
  }

  private leave(room: string, as: string): void {
    const { base, key } = this.page.door();
    try { fetch(base + "/api/rooms/" + encodeURIComponent(room) + "/leave", { method: "POST", keepalive: true, headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) }, body: JSON.stringify({ as }) }).catch(() => {}); } catch {}
  }

  hangUp = (): void => {
    shut(this.socket); shut(this.socketTried);
    this.socket = null; this.socketTried = null;
    clearTimeout(this.readAgain);
  };

  startOver = (): void => {
    this.watch += 1; this.hangUp();
    this.sockets = true; this.retry = 0; this.socketDue = false; status().hidden = true;
  };

  connect = (name: string): void => {
    const turn = ++this.watch;
    this.hangUp();
    if (!this.sockets) return this.readInstead(name);
    this.listen(name, turn, false);
  };

  socketAgain = (): void => {
    const current = this.page.current();
    if (this.sockets || document.hidden || !current || !this.page.me()) return;
    shut(this.socketTried);
    this.socketTriedAt = Date.now();
    this.listen(current, this.watch, true);
  };

  catchUp = async (name: string): Promise<void> => {
    if (!this.sockets) this.readAgainLater(name);
    if (this.catching && this.catching.name === name) { this.catching.again = true; return; }
    const mine: Catching = (this.catching = { name, held: [], again: true });
    try {
      while (mine.again) {
        mine.again = false;
        const withoutSocket = !this.sockets;
        let news: News | null = null;
        try { news = await this.read<News>("/api/rooms/" + encodeURIComponent(name) + "/messages?after=" + (withoutSocket ? Math.max(this.page.lastSeq(), this.heardTo) : this.page.lastSeq())); } catch {}
        if (this.catching !== mine) return;
        if (this.page.current() !== name) break;
        const notYetShown = news ? news.messages : [];
        if (mine.again) notYetShown.forEach((line) => this.page.arrive(line));
        else { this.catching = null; [...notYetShown, ...mine.held].forEach((line) => this.page.arrive(line)); }
        if (news && withoutSocket) this.heardWithoutSocket(news);
      }
    } finally { if (this.catching === mine) this.catching = null; }
  };

  private readInstead(name: string): void {
    status().textContent = navigator.onLine === false ? OFFLINE : NOT_LIVE; status().hidden = false;
    if (!document.hidden) this.catchUp(name);
  }

  private readAgainLater(name: string): void {
    clearTimeout(this.readAgain);
    this.readAgain = setTimeout(() => { if (!document.hidden && this.page.current() === name) this.catchUp(name); }, this.readAgainEveryMs);
  }

  private heardWithoutSocket(news: News): void {
    this.heardTo = news.last || this.heardTo;
    (news.events || []).forEach((event) => { if (event.kind === "react" || event.kind === "unreact") this.page.applyReaction({ ...event, on: event.on ?? event.kind === "react" }); });
    if (Date.now() - this.socketTriedAt >= (this.socketDue ? this.socketTriedNoSoonerThanMs : this.socketTriedAgainEveryMs)) { this.socketDue = false; this.socketAgain(); }
  }

  private listen(name: string, turn: number, quietly: boolean): void {
    const { base, key } = this.page.door();
    const address = new URL(base || location.origin);
    const ws = new WebSocket((address.protocol === "https:" ? "wss://" : "ws://") + address.host + "/api/rooms/" + encodeURIComponent(name) + "/ws?as=" + encodeURIComponent(this.page.me()!.as), key ? ["pony.v1", "pony.key." + key] : ["pony.v1"]);
    if (quietly) this.socketTried = ws; else this.socket = ws;
    let opened = false;
    ws.onopen = async () => {
      if (quietly) {
        if (this.socketTried !== ws || this.page.current() !== name || turn !== this.watch) return ws.close();
        this.socketTried = null; turn = ++this.watch; this.hangUp(); this.socket = ws; this.sockets = true;
      }
      opened = true; status().hidden = true; status().textContent = RECONNECTING;
      if (document.hidden) this.stepOut();
      try { await this.catchUp(name); } finally { this.retry = 0; }
    };
    ws.onmessage = (event) => {
      let data: Heard;
      try { data = JSON.parse(event.data); } catch { return; }
      if (this.page.current() !== name || turn !== this.watch) return;
      if (data.type === "message") { if (this.catching) this.catching.held.push(data.message); else this.page.arrive(data.message); }
      if (data.type === "reaction") this.page.applyReaction(data);
    };
    ws.onclose = () => {
      if (this.socketTried === ws) this.socketTried = null;
      if (quietly && !opened) return;
      if (this.page.current() !== name || turn !== this.watch) return;
      if (!opened && this.retry >= SOCKET_TRIES_BEFORE_PLAIN_READS) this.retry = 0;
      if (!opened && !this.retry) { this.sockets = false; this.socket = null; this.socketDue = true; return this.readInstead(name); }
      this.retry += 1; status().hidden = false;
      setTimeout(() => { if (this.page.current() === name && turn === this.watch) this.connect(name); }, Math.min(15000, 1000 * this.retry));
    };
  }
}

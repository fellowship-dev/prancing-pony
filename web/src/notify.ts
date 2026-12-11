import { apiAt, fromBase64url, isOlderInn, roomNotifyAt, type Door, type NotifyLevel } from "./api.ts";
import { innHere, innsKept, nameAt, pushScopeOf, sameDoor, store, type Inn } from "./inns.ts";
import { bareName } from "./names.ts";

export interface Bell {
  door(): Door;
  me(): { as: string } | null;
  current(): string | null;
  note(text: string): void;
  closeSheet(): void;
  canOpen(room: string): boolean;
  openRoom(room: string): void;
  switchInn(one: Inn, room: string | undefined): void;
  room(name: string): { notify?: unknown; dm?: unknown } | undefined;
  choose(kind: string, title: string, words: string, choices: readonly (readonly [string, string])[], now: string, pick: (value: string) => Promise<void>): void;
}

export interface Said {
  nick: string;
  body: unknown;
}

interface Pushed {
  openRoom?: string;
  scope?: string;
}

const NOTIFY_OFF = "Notify me of mentions", NOTIFY_OPEN = "Notifying you while this page is open", NOTIFY_CLOSED = "Notifying you, even when closed";
const REFUSED = "This browser is not allowing notifications for this page.";

const LEVELS: readonly (readonly [NotifyLevel, string])[] = [["all", "Everything"], ["mentions", "@mentions"], ["friends", "@mentions from friends"], ["none", "Nothing"]];
const LEVEL_WORDS = "What this room sends you as a notice, on every device you are notified on.";

const row = (): HTMLElement => document.getElementById("notifyBtn")!;

const levelOf = (held: unknown): NotifyLevel | null => LEVELS.find(([level]) => level === held)?.[0] || null;

const notifying = (kept: string | null): boolean => (kept === "push" || kept === "on") && "Notification" in window && Notification.permission === "granted";

const notifyLabel = (kept: string | null): string => (!notifying(kept) ? NOTIFY_OFF : kept === "push" ? NOTIFY_CLOSED : NOTIFY_OPEN);

export function tabTitle(mentioned: Set<string>, unread: Set<string>, heading: string | null, innName: string | null): string {
  const total = mentioned.size || unread.size;
  return (total ? "(" + total + ") " : "") + (heading !== null ? heading + " · " : "") + (innName !== null ? innName : "The Prancing Pony");
}

function activated(registration: ServiceWorkerRegistration): Promise<void> {
  const coming = registration.installing || registration.waiting;
  if (registration.active || !coming) return Promise.resolve();
  return new Promise((done) => coming.addEventListener("statechange", () => { if (coming.state === "activated") done(); }));
}

export class Notices {
  readonly bell: Bell;

  constructor(bell: Bell) {
    this.bell = bell;
    row().onclick = () => this.ask();
    const picker = document.getElementById("roomNotifyBtn");
    if (picker) picker.onclick = () => this.pickLevel();
    this.drawNotify();
    if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", (event) => this.openPushed(event.data || {}));
  }

  drawNotify = (): void => {
    const able = "Notification" in window;
    row().hidden = !able;
    if (able) row().querySelector(".name")!.textContent = notifyLabel(store.get("notify"));
  };

  ask = async (): Promise<void> => {
    if (notifying(store.get("notify"))) { await this.pushOff(); store.set("notify", "off"); return this.drawNotify(); }
    const answer = await Notification.requestPermission();
    if (answer !== "granted") { store.set("notify", "off"); this.bell.note(REFUSED); return this.drawNotify(); }
    store.set("notify", (await this.pushOn()) ? "push" : "on");
    this.drawNotify();
  };

  drawRoomNotify = (): void => {
    const picker = document.getElementById("roomNotifyBtn");
    if (!picker) return;
    const level = this.levelHere();
    picker.hidden = !level;
    if (level) picker.querySelector(".hint")!.textContent = LEVELS.find(([one]) => one === level)![1];
  };

  pickLevel = (): void => {
    const name = this.bell.current(), level = this.levelHere();
    if (!name || !level) return;
    const title = this.bell.room(name)?.dm ? "Notices from these messages" : "Notices from #" + name;
    this.bell.choose("notify", title, LEVEL_WORDS, LEVELS, level, async (value) => {
      const room = this.bell.room(name);
      try {
        const kept = await roomNotifyAt(this.bell.door(), name, levelOf(value) || level, this.bell.me()?.as);
        if (room) room.notify = levelOf(kept.level) || value;
      } catch (error) {
        if (!isOlderInn(error)) throw error;
        if (room) delete room.notify;
      }
      this.drawRoomNotify();
    });
  };

  renewPush = (): void => { if (store.get("notify") === "push") this.pushOn(); };

  notify = (message: Said): void => {
    if (store.get("notify") !== "on" || !("Notification" in window) || Notification.permission !== "granted") return;
    const current = String(this.bell.current());
    try {
      const shown = new Notification(bareName(message.nick) + (current.startsWith("dm-") ? "" : " in #" + current), { body: String(message.body).slice(0, 160), tag: "pony-" + current });
      shown.onclick = () => { window.focus(); shown.close(); };
    } catch {}
  };

  pushOn = async (): Promise<boolean> => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return false;
    const one = this.here(), as = this.bell.me()!.as;
    if (!one) return false;
    let info: { key: string };
    try { info = await apiAt<{ key: string }>(one, "GET", "/api/push/key"); } catch { return false; }
    try {
      const registration = await navigator.serviceWorker.register("/sw.js", { scope: pushScopeOf(one) });
      await activated(registration);
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64url(info.key) });
      await apiAt(one, "POST", "/api/push/subscribe", { as, subscription: subscription.toJSON() });
      return true;
    } catch { return false; }
  };

  pushOff = async (): Promise<void> => {
    for (const one of innsKept()) {
      try {
        const registration = await this.pushesOf(one);
        const subscription = registration && (await registration.pushManager.getSubscription());
        if (!subscription) continue;
        const name = nameAt(one.id) || String(one.nick || "").replace(/^@/, "");
        if (sameDoor(one, this.bell.door()) || name) {
          try {
            const as = sameDoor(one, this.bell.door()) ? this.bell.me()!.as : (await apiAt<{ as: string }>(one, "POST", "/api/hello", { name })).as;
            await apiAt(one, "POST", "/api/push/unsubscribe", { as, endpoint: subscription.endpoint });
          } catch {}
        }
        await subscription.unsubscribe();
      } catch {}
    }
  };

  pushesOf = async (one: Inn | undefined): Promise<ServiceWorkerRegistration | null> => {
    try {
      const scope = pushScopeOf(one);
      const registration = await navigator.serviceWorker.getRegistration(scope);
      return registration && registration.scope === scope ? registration : null;
    } catch { return null; }
  };

  forgetPushesOf = async (one: Inn): Promise<void> => {
    try { const registration = await this.pushesOf(one); if (registration) await registration.unregister(); } catch {}
  };

  clearNotices = async (room: string): Promise<void> => {
    try {
      const registration = await this.pushesOf(this.here());
      if (!registration || typeof registration.getNotifications !== "function") return;
      for (const notice of await registration.getNotifications({ tag: "pony-" + room })) notice.close();
    } catch {}
  };

  private levelHere(): NotifyLevel | null {
    const name = this.bell.current();
    return name ? levelOf(this.bell.room(name)?.notify) : null;
  }

  private here(): Inn | undefined {
    return innHere(this.bell.door());
  }

  private openPushed({ openRoom: room, scope }: Pushed): void {
    this.bell.closeSheet();
    const one = scope && innsKept().find((kept) => pushScopeOf(kept) === scope);
    if (one && !sameDoor(one, this.bell.door())) return this.bell.switchInn(one, room);
    if (room && this.bell.canOpen(room)) this.bell.openRoom(room);
  }
}

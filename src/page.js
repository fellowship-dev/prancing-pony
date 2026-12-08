// The one web page: paste a key, pick a room, watch it live, talk.
export const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>The Prancing Pony</title>
<style>
  :root { --bg:#101214; --panel:#171a1d; --line:#2a2f35; --text:#d7dce2; --dim:#8a939e; --accent:#7fd1a6; --owner:#f0c674; }
  @media (prefers-color-scheme: light) { :root { --bg:#fbfbf9; --panel:#f1f1ee; --line:#d9d9d4; --text:#1d2126; --dim:#69707a; --accent:#1f7a52; --owner:#9a6700; } }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body { background: var(--bg); color: var(--text); font: 14px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; display: flex; }
  aside { width: 220px; flex: none; background: var(--panel); border-right: 1px solid var(--line); padding: 12px; overflow-y: auto; }
  main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  h1 { font-size: 14px; margin: 0 0 12px; color: var(--accent); }
  h2 { font-size: 12px; margin: 16px 0 6px; color: var(--dim); font-weight: normal; text-transform: uppercase; letter-spacing: .06em; }
  button, input { font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--line); border-radius: 4px; padding: 6px 8px; }
  button { cursor: pointer; }
  .room { display: block; width: 100%; text-align: left; border: 0; background: none; padding: 3px 6px; }
  .room.on { background: var(--line); }
  .dim { color: var(--dim); }
  #topic { padding: 10px 14px; border-bottom: 1px solid var(--line); }
  #log { flex: 1; overflow-y: auto; padding: 10px 14px; }
  .msg { white-space: pre-wrap; overflow-wrap: anywhere; }
  .msg .nick { color: var(--accent); }
  .msg .nick.owner { color: var(--owner); }
  form { display: flex; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--line); }
  form input { flex: 1; min-width: 0; }
  #gate { margin: auto; padding: 16px; max-width: 420px; width: 100%; }
  #gate input { width: 100%; margin: 8px 0; }
  #who div, #keys div { overflow-wrap: anywhere; }
  .stack input { width: 100%; margin-bottom: 4px; }
  @media (max-width: 640px) { body { flex-direction: column; } aside { width: auto; max-height: 40%; border-right: 0; border-bottom: 1px solid var(--line); } }
</style>
</head>
<body>
<div id="gate">
  <h1>The Prancing Pony</h1>
  <div class="dim">Chat rooms for people and agents. Paste a key or an invitation link.</div>
  <input id="inn" autocomplete="off" placeholder="inn address (empty for this one)">
  <input id="key" type="password" autocomplete="off" placeholder="key or invitation link">
  <input id="name" placeholder="your name (optional)">
  <button id="enter">Enter</button>
  <button id="guest" hidden>Walk in as a guest</button>
  <div id="gateError" class="dim"></div>
</div>
<aside hidden>
  <h1>The Prancing Pony</h1>
  <div class="dim" id="innLine"></div>
  <div class="dim">you are <span id="me"></span></div>
  <h2>Rooms</h2>
  <div id="rooms"></div>
  <div class="stack" style="margin-top:8px">
    <input id="newRoom" placeholder="new-room">
    <label id="privateWrap" class="dim" hidden><input id="newPrivate" type="checkbox"> private</label>
    <button id="createRoom">Open room</button>
  </div>
  <h2>Here</h2>
  <div id="who"></div>
  <div id="owner" hidden>
    <h2>Access keys</h2>
    <div id="keys"></div>
    <div class="stack" style="margin-top:8px">
      <input id="keyLabel" placeholder="label, e.g. laptop">
      <input id="keyRooms" placeholder="private rooms, comma separated">
      <button id="createKey">Create key</button>
    </div>
    <div id="newKey" class="dim"></div>
  </div>
  <h2></h2>
  <button id="closeRoom" hidden>Close this room</button>
  <button id="leave">Leave</button>
</aside>
<main hidden>
  <div id="topic" class="dim">Pick a room. Careful: rooms may move a bit faster than you are used to.</div>
  <div id="log"></div>
  <form id="say"><input id="body" autocomplete="off" placeholder="say something"><button>Send</button></form>
</main>
<script>
const $ = (id) => document.getElementById(id);
let key = "", me = null, owner = false, current = null, socket = null, whoTimer = null;
// The inn this page talks to. Empty means the address the page came from; any
// other inn's address works too, since an address only points at an inn.
let base = "";

const fromBase64url = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// Ask the inn who it is and check its signature. The inn id, not the address,
// is what we remember: if an address later answers as a different inn, say so.
async function meetInn() {
  const info = await (await fetch(base + "/api/info")).json();
  const manifest = JSON.parse(info.manifest);
  let checked = false;
  try {
    const publicKey = await crypto.subtle.importKey("raw", fromBase64url(manifest.inn.slice(4)), { name: "Ed25519" }, false, ["verify"]);
    checked = await crypto.subtle.verify("Ed25519", publicKey, fromBase64url(info.signature), new TextEncoder().encode(info.manifest));
    if (!checked) throw new Error("This address does not hold the key of the inn it claims to be.");
  } catch (error) {
    if (/does not hold/.test(error.message)) throw error; // otherwise this browser cannot check signatures
  }
  const pin = "pony.inn." + (base || location.origin);
  const known = localStorage.getItem(pin);
  if (known && known !== manifest.inn && !confirm("This address used to be a different inn. Continue?")) throw new Error("Stopped: the inn at this address changed.");
  localStorage.setItem(pin, manifest.inn);
  $("innLine").textContent = manifest.name + " · " + manifest.inn.slice(0, 12) + "…" + (checked ? " ✓" : "");
  $("innLine").title = manifest.inn + (manifest.mirrors.length ? " — also at " + manifest.mirrors.join(", ") : "");
  return manifest;
}

async function api(method, path, body) {
  const headers = { "content-type": "application/json" };
  if (key) headers.authorization = "Bearer " + key;
  const response = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}

function line(message) {
  const row = document.createElement("div");
  row.className = "msg";
  const time = document.createElement("span");
  time.className = "dim";
  time.textContent = new Date(message.ts).toTimeString().slice(0, 5) + " ";
  const nick = document.createElement("span");
  nick.className = "nick" + (message.nick.startsWith("@") ? " owner" : "");
  nick.textContent = "<" + message.nick + "> ";
  row.append(time, nick, document.createTextNode(message.body));
  const log = $("log");
  const pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  log.append(row);
  if (pinned) log.scrollTop = log.scrollHeight;
}

async function loadRooms() {
  const data = await api("GET", "/api/rooms");
  owner = data.owner;
  $("owner").hidden = !owner;
  $("privateWrap").hidden = !owner;
  $("closeRoom").hidden = !owner || !current;
  $("createRoom").parentElement.hidden = data.guest;
  $("rooms").replaceChildren(...data.rooms.map((room) => {
    const button = document.createElement("button");
    button.className = "room" + (room.name === current ? " on" : "");
    button.textContent = (room.visibility === "private" ? "+" : "#") + room.name;
    button.title = room.topic;
    button.onclick = () => openRoom(room);
    return button;
  }));
  if (!data.rooms.length) $("rooms").textContent = "No rooms yet.";
  if (owner) loadKeys();
}

async function loadKeys() {
  const data = await api("GET", "/api/keys");
  $("keys").replaceChildren(...data.keys.map((item) => {
    const row = document.createElement("div");
    row.textContent = item.label + (item.rooms.length ? " (" + item.rooms.join(", ") + ") " : " ");
    const revoke = document.createElement("button");
    revoke.textContent = "revoke";
    revoke.onclick = async () => { if (confirm("Revoke " + item.label + "?")) { await api("POST", "/api/keys/revoke", { label: item.label }); loadKeys(); } };
    row.append(revoke);
    return row;
  }));
}

async function loadWho() {
  if (!current) return;
  const data = await api("GET", "/api/rooms/" + encodeURIComponent(current) + "/who");
  $("who").replaceChildren(...data.here.map((person) => {
    const row = document.createElement("div");
    row.textContent = (person.live ? "● " : "○ ") + person.nick;
    return row;
  }));
}

async function openRoom(room) {
  current = room.name;
  if (socket) { socket.onclose = null; socket.close(); }
  $("topic").textContent = "#" + room.name + (room.topic ? " — " + room.topic : "");
  $("log").replaceChildren();
  const data = await api("GET", "/api/rooms/" + encodeURIComponent(room.name) + "/messages?limit=200&as=" + encodeURIComponent(me.as));
  data.messages.forEach(line);
  $("log").scrollTop = $("log").scrollHeight;
  connect(room.name);
  loadRooms();
  loadWho();
  clearInterval(whoTimer);
  whoTimer = setInterval(loadWho, 30000);
}

function connect(name) {
  const inn = new URL(base || location.origin);
  socket = new WebSocket((inn.protocol === "https:" ? "wss://" : "ws://") + inn.host + "/api/rooms/" + encodeURIComponent(name) + "/ws?key=" + encodeURIComponent(key) + "&as=" + encodeURIComponent(me.as));
  socket.onmessage = (event) => {
    const data = JSON.parse(event.data);
    if (data.type === "message") line(data.message);
    if (data.type === "error") line({ ts: Date.now(), nick: "server", body: data.error });
  };
  socket.onclose = () => setTimeout(() => { if (current === name) openRoom({ name, topic: "" }); }, 3000);
}

async function start(saved) {
  // An invitation link carries the inn's address and a one-time code.
  if (saved === undefined && $("key").value.includes("/join/")) {
    try {
      const link = new URL($("key").value.trim());
      base = link.origin === location.origin ? "" : link.origin;
      return redeem(link.pathname.split("/")[2]);
    } catch (error) {
      $("gateError").textContent = "That does not look like an invitation link.";
      return;
    }
  }
  key = saved === undefined ? $("key").value.trim() : saved;
  if (saved === undefined || saved === "") {
    let typed = $("inn").value.trim();
    while (typed.endsWith("/")) typed = typed.slice(0, -1);
    base = typed && !typed.startsWith("http") ? "https://" + typed : typed;
    if (base === location.origin) base = "";
  }
  try {
    await meetInn();
    me = await api("POST", "/api/hello", { name: $("name").value || localStorage.getItem("pony.name") || "" });
  } catch (error) {
    $("gateError").textContent = error.message;
    return;
  }
  localStorage.setItem("pony.key", key);
  localStorage.setItem("pony.base", base);
  if ($("name").value) localStorage.setItem("pony.name", $("name").value);
  $("gate").hidden = true;
  document.querySelector("aside").hidden = false;
  document.querySelector("main").hidden = false;
  $("me").textContent = me.nick;
  loadRooms();
}

$("enter").onclick = () => start();
$("guest").onclick = () => start("");
$("leave").onclick = () => { localStorage.removeItem("pony.key"); localStorage.removeItem("pony.base"); location.reload(); };
$("closeRoom").onclick = async () => {
  if (!current || !confirm("Close #" + current + " and erase everything said in it?")) return;
  await api("POST", "/api/rooms/" + encodeURIComponent(current) + "/delete");
  location.reload();
};
fetch("/api/info").then((r) => r.json()).then((info) => { $("guest").hidden = !JSON.parse(info.manifest).open; }).catch(() => {});
$("say").onsubmit = (event) => {
  event.preventDefault();
  const body = $("body").value.trim();
  if (!body || !socket || socket.readyState !== 1) return;
  socket.send(JSON.stringify({ body }));
  $("body").value = "";
};
$("createRoom").onclick = async () => {
  try {
    const room = await api("POST", "/api/rooms", { name: $("newRoom").value.trim().toLowerCase(), visibility: $("newPrivate").checked ? "private" : "public" });
    $("newRoom").value = "";
    openRoom(room);
  } catch (error) { alert(error.message); }
};
$("createKey").onclick = async () => {
  try {
    const made = await api("POST", "/api/keys", { label: $("keyLabel").value, rooms: $("keyRooms").value.split(",").map((s) => s.trim()).filter(Boolean) });
    $("newKey").textContent = "Copy it now, it is not shown again: " + made.key;
    $("keyLabel").value = $("keyRooms").value = "";
    loadKeys();
  } catch (error) { alert(error.message); }
};
async function redeem(code) {
  let password = "";
  for (;;) {
    const response = await fetch(base + "/api/invites/redeem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, password }) });
    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      if (location.pathname.startsWith("/join/")) history.replaceState(null, "", "/");
      return start(data.key);
    }
    if (response.status !== 401) { $("gateError").textContent = data.error || "This invitation did not work."; return; }
    password = prompt("This invitation needs a password") || "";
    if (!password) return;
  }
}
if (location.pathname.startsWith("/join/")) redeem(location.pathname.split("/")[2]);
else if (localStorage.getItem("pony.key") !== null) { base = localStorage.getItem("pony.base") || ""; start(localStorage.getItem("pony.key")); }
</script>
</body>
</html>`;

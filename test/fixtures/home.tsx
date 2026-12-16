import { render } from "preact";
import { useState } from "preact/hooks";
import { ChatHistory } from "../../web/src/home/chat-history.tsx";
import { HomeAccountGate } from "../../web/src/home/account.tsx";
import { HomeRailButton, HomeSidebar, PonyWelcome, type HomeChat, type HomeSection } from "../../web/src/home/home.tsx";
import { NewChat, type HomeParticipant } from "../../web/src/home/new-chat.tsx";

const welcome = { id: "welcome", name: "Pony welcome" };
const privateChat = { id: "evening", name: "Evening plans", unread: true };
const query = new URLSearchParams(location.search);
const chats = query.has("empty") ? [] : [welcome, privateChat];

const participants: HomeParticipant[] = [
  { id: "agent-one", name: "Aster", kind: "agent" },
  { id: "agent-two", name: "Birch agent", kind: "agent" },
  { id: "contact-rowan", name: "Rowan", kind: "friend" },
];
const requests = { opens: [] as string[][], sends: [] as { room: string; body: string; once: string }[] };
const delivered = new Map<string, string>();
Object.assign(window, { homeGroupRequests: requests, homeGroupDelivered: delivered });
const loadParticipants = async () => query.has("group") ? [...participants, ...participants.slice(0, 1)] : [];
async function openGroup(ids: string[]) {
  requests.opens.push(ids);
  if (requests.opens.length === 1) throw new Error("Group response lost");
  return "group-fixture";
}
async function sendMessage(room: string, body: string, once: string) {
  requests.sends.push({ room, body, once });
  if (body === "Fixture refusal") {
    if (!delivered.has(once)) {
      delivered.set(once, body);
      throw new Error("No response");
    }
    return "Home didn’t accept this retry. Try again later.";
  }
  if (body === "Immediate refusal") return "Home didn’t accept this message. Shorten it and try again.";
  delivered.set(once, body);
  if (requests.sends.length === 1 || body === "Fixture lost on navigation") throw new Error("Message response lost");
}

async function readMessages() {
  return [...delivered.values()].map((body, index) => ({ seq: index + 1, nick: "You", body }));
}

function Fixture({ signOut, signingOut, signOutError }: {
  signOut?: () => void;
  signingOut?: boolean;
  signOutError?: string;
}) {
  const [home, setHome] = useState(true);
  const [listOpen, setListOpen] = useState(false);
  const [section, setSection] = useState<HomeSection>("chats");
  const [selected, setSelected] = useState<string | null>(chats.length ? welcome.id : null);
  const [draft, setDraft] = useState(false);
  const [group, setGroup] = useState<HomeChat | null>(null);
  const openSection = (next: HomeSection) => {
    setSection(next);
    setListOpen(false);
    setDraft(false);
  };
  return (
    <div id="app">
      <nav id="rooms" aria-label="Home navigation" class={listOpen ? "open" : undefined}>
        {home && <HomeSidebar
          section={section}
          chats={group ? [...chats, group] : chats}
          selectedChat={draft ? null : selected}
          onSection={openSection}
          onChat={(id) => { setSelected(id); openSection("chats"); }}
          onNewChat={() => { openSection("chats"); setDraft(true); }}
        />}
      </nav>
      <nav id="inns" aria-label="Workspaces">
        <HomeRailButton active={home} onOpen={() => { setHome(true); openSection("chats"); }} />
        <button type="button" class="inn" data-tint="moss" aria-label="Birch" onClick={() => { setHome(false); setListOpen(false); }}>B</button>
      </nav>
      <main>
        <header class="head">
          <button type="button" class="icon" id="roomsBtn" aria-expanded={listOpen} aria-controls="rooms" onClick={() => setListOpen(!listOpen)}>Menu</button>
          <h2>{home ? (section === "friends" ? "Friends" : section === "agents" ? "My Agents" : "Chats") : "Birch"}</h2>
        </header>
        {signOut && <button type="button" class="quiet" disabled={signingOut} onClick={signOut}>Sign out</button>}
        {signOutError && <p role="alert">{signOutError}</p>}
        <NewChat active={home && section === "chats" && draft}
          loadParticipants={loadParticipants} openGroup={openGroup} sendMessage={sendMessage}
          onConnect={() => openSection("agents")} onCancel={() => openSection("chats")}
          onSent={(chat) => { setGroup(chat); setSelected(chat.id); openSection("chats"); }} />
        {home && section === "chats" && !draft && (selected === group?.id && group
          ? <ChatHistory key={group.id} chat={group} readMessages={readMessages} sendMessage={sendMessage} />
          : selected === welcome.id
          ? <PonyWelcome onConnect={() => openSection("agents")} />
          : selected === privateChat.id && <p>Evening plans with Rowan</p>)}
      </main>
    </div>
  );
}

render(query.has("account")
  ? <HomeAccountGate>{({ signOut, signingOut, signOutError }) => (
    <Fixture signOut={signOut} signingOut={signingOut} signOutError={signOutError} />
  )}</HomeAccountGate>
  : <Fixture />, document.body);

import { render } from "preact";
import { useState } from "preact/hooks";
import { HomeRailButton, HomeSidebar, PonyWelcome, type HomeSection } from "../../web/src/home/home.tsx";

const welcome = { id: "welcome", name: "Pony welcome" };
const privateChat = { id: "evening", name: "Evening plans", unread: true };
const chats = location.search ? [] : [welcome, privateChat];

function Fixture() {
  const [home, setHome] = useState(true);
  const [listOpen, setListOpen] = useState(false);
  const [section, setSection] = useState<HomeSection>("chats");
  const [selected, setSelected] = useState<string | null>(chats.length ? welcome.id : null);
  const [draft, setDraft] = useState(false);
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
          chats={chats}
          selectedChat={selected}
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
        {home && section === "chats" && (draft ? <h2>Choose participants</h2> : selected === welcome.id
          ? <PonyWelcome onConnect={() => openSection("agents")} />
          : selected === privateChat.id && <p>Evening plans with Rowan</p>)}
      </main>
    </div>
  );
}

render(<Fixture />, document.body);

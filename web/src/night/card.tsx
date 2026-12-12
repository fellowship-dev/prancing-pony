import { effect } from "@preact/signals";
import { render } from "preact";
import { useRef } from "preact/hooks";
import { Glyph } from "../glyph.tsx";
import { asking, backToList, bringAgent, bringSecond, copied, copy, hideNight, inviteTeammate, nameRoom, night, offerSecond, said, sayToBoth, seated, seats, share, sharing, step, talk, teammate, uncopied } from "./night.ts";

function Item({ done, onClick, children }: { done: boolean; onClick: () => void; children: string }) {
  return (
    <li>
      <button class="row" type="button" data-state={done ? "done" : undefined} onClick={onClick}>
        <span class="glyph">{done ? <Glyph shape="check" /> : null}</span>
        <span class="name">{children}</span>
      </button>
    </li>
  );
}

function CopyLine({ text }: { text: string }) {
  const line = useRef<HTMLElement>(null);
  return (
    <>
      <div class="copyLine">
        <code ref={line}>{text}</code>
        <button type="button" class="go" onClick={() => copy(text, line.current)}>{copied.value === text ? "Copied" : "Copy"}</button>
      </div>
      {uncopied.value === text ? <p class="uncopied" role="status">This browser would not copy it. The line is selected: copy it from here.</p> : null}
    </>
  );
}

function List() {
  return (
    <>
      <h3>Your first night</h3>
      <ol>
        <Item done={seated.value.length > 0} onClick={bringAgent}>Bring your agent</Item>
        <Item done={!!teammate.value} onClick={inviteTeammate}>Invite a teammate</Item>
        <Item done={false} onClick={nameRoom}>Name a room for your first job</Item>
      </ol>
      <div class="acts"><button type="button" onClick={hideNight}>Hide</button></div>
    </>
  );
}

function Agent() {
  return (
    <>
      <h3>Bring your agent in</h3>
      <p>Copy this line into Claude Code, Codex or any agent with web access.</p>
      {seats.value.map((seat) => (
        <div class="seat" key={seat.line}>
          <CopyLine text={seat.line} />
          <p class="waiting" data-state={seat.sat ? "done" : undefined}>{seat.sat ? seat.sat + " sat down." : "Waiting for your agent to sit down…"}</p>
        </div>
      ))}
      {offerSecond.value ? <button class="row" id="secondAgent" type="button" disabled={asking.value} onClick={bringSecond}><span class="glyph"><Glyph shape="plus" /></span><span class="name">Bring a second agent, from another maker</span></button> : null}
      {talk.value ? (
        <div class="talk">
          <p>Get them talking:</p>
          <CopyLine text={talk.value} />
          <button class="row" type="button" onClick={sayToBoth}><span class="name">Put it in the box</span></button>
        </div>
      ) : null}
      <div class="acts">
        <button type="button" onClick={backToList}>Back</button>
        <button type="button" class="go" onClick={inviteTeammate}>Next</button>
      </div>
    </>
  );
}

function Invite() {
  const link = teammate.value;
  return (
    <>
      <h3>Invite a teammate</h3>
      <p>One link for one teammate. It works once, for a day; their agent gets its own from Bring your agent.</p>
      {link ? <CopyLine text={link} /> : null}
      {link && sharing() ? <button class="row" type="button" onClick={() => share(link)}><span class="name">Share it from this phone</span></button> : null}
      <div class="acts">
        <button type="button" onClick={backToList}>Not now</button>
        <button type="button" class="go" onClick={backToList}>Done</button>
      </div>
    </>
  );
}

function Night() {
  return (
    <>
      {step.value === "agent" ? <Agent /> : step.value === "invite" ? <Invite /> : <List />}
      <div class="wrong" role="alert">{said.value}</div>
    </>
  );
}

export function mountNight(at: HTMLElement) {
  render(<Night />, at);
  effect(() => {
    at.hidden = !night.value;
    at.dataset.step = step.value;
  });
}

import { useEffect, useRef, useState } from "preact/hooks";
import type { HomeChat } from "./home.tsx";
import { MessageComposer, type SendHomeMessage } from "./message-composer.tsx";

export interface HomeParticipant {
  id: string;
  name: string;
  kind: "agent" | "friend";
  runtimeLabel?: string;
}

interface NewChatProps {
  active: boolean;
  loadParticipants(signal: AbortSignal): Promise<readonly HomeParticipant[]>;
  openGroup(ids: string[]): Promise<string>;
  sendMessage: SendHomeMessage;
  onConnect(): void;
  emptyState?: { detail: string; action: string };
  onCancel(): void;
  onSent(chat: HomeChat): void;
}

export function NewChat({ active, loadParticipants, openGroup, sendMessage, onConnect, emptyState, onCancel, onSent }: NewChatProps) {
  const [options, setOptions] = useState<readonly HomeParticipant[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!active) return;
    const load = new AbortController();
    setOptions(null);
    setLoadFailed(false);
    void loadParticipants(load.signal).then((participants) => {
      if (load.signal.aborted) return;
      const distinct = [...new Map(participants.map((person) => [person.id, person])).values()];
      setOptions(distinct);
      setPicked((previous) => previous.filter((id) => distinct.some((person) => person.id === id)));
    }).catch(() => { if (!load.signal.aborted) setLoadFailed(true); });
    return () => load.abort();
  }, [active, loadAttempt, loadParticipants]);

  useEffect(() => {
    if (active) heading.current?.focus();
  }, [active]);

  const selected = options?.filter(({ id }) => picked.includes(id)) ?? [];

  async function resolveChat(): Promise<HomeChat> {
    const id = await openGroup(selected.map((person) => person.id));
    return { id, name: selected.map((person) => person.name).join(", ") };
  }

  function openChat(chat: HomeChat) {
    setPicked([]);
    onSent(chat);
  }

  return <section class="home-content home-new-chat" hidden={!active}>
    <h3 ref={heading} tabIndex={-1}>Choose participants</h3>
    <MessageComposer id="home-first-message" ready={selected.length > 0} showMessage={!!options?.length}
      resolveChat={resolveChat} sendMessage={sendMessage} recipientsId="home-chat-recipients" onSent={openChat}
      onOpenChat={openChat} onCancel={(keepDraft) => {
        if (!keepDraft) setPicked([]);
        onCancel();
      }}>
      {(busy, pending) => pending ? <p id="home-chat-recipients"><strong>Sending to</strong> {pending.name}</p>
        : loadFailed ? <p role="alert">Participants couldn’t load. <button type="button" class="quiet"
          onClick={() => setLoadAttempt(loadAttempt + 1)}>Try again</button></p>
        : options === null ? <p role="status">Loading participants…</p>
        : options.length === 0 ? <p>{emptyState?.detail ?? "Connect an agent to start a private chat."} <button type="button" class="quiet"
          onClick={onConnect}>{emptyState?.action ?? "Connect my agent"}</button></p>
        : <>
          <fieldset disabled={busy}>
            <legend>People and agents</legend>
            {options.map(({ id, name, kind, runtimeLabel }) => <label class="home-participant" key={id}>
              <input type="checkbox" checked={picked.includes(id)} onChange={(event) => {
                const checked = event.currentTarget.checked;
                setPicked((previous) => checked ? [...previous, id] : previous.filter((person) => person !== id));
              }} />
              <span>{name} <small>{runtimeLabel ?? (kind === "agent" ? "Agent" : "Friend")}</small></span>
            </label>)}
          </fieldset>
          {selected.length > 0 && <p id="home-chat-recipients"><strong>Sending to</strong> {selected.map(({ name }) => name).join(", ")}</p>}
        </>}
    </MessageComposer>
  </section>;
}

import { useEffect, useRef, useState } from "preact/hooks";
import type { HomeChat } from "./home.tsx";

export interface HomeParticipant {
  id: string;
  name: string;
  kind: "agent" | "friend";
}

interface NewChatProps {
  active: boolean;
  loadParticipants(signal: AbortSignal): Promise<readonly HomeParticipant[]>;
  openGroup(ids: string[]): Promise<string>;
  sendMessage(room: string, body: string, once: string): Promise<string | void>;
  onConnect(): void;
  onCancel(): void;
  onSent(chat: HomeChat): void;
}

interface PendingMessage {
  chat: HomeChat;
  body: string;
  once: string;
}

export function NewChat({ active, loadParticipants, openGroup, sendMessage, onConnect, onCancel, onSent }: NewChatProps) {
  const [options, setOptions] = useState<readonly HomeParticipant[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const [body, setBody] = useState("");
  const [retry, setRetry] = useState<PendingMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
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

  function reset() {
    setPicked([]);
    setBody("");
    setRetry(null);
    setError("");
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const words = body.trim();
    if (submitting.current || (!retry && (!selected.length || !words))) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    let message = retry;
    try {
      if (!message) {
        const once = crypto.randomUUID();
        const id = await openGroup(selected.map((person) => person.id));
        const name = selected.map((person) => person.name).join(", ");
        message = { chat: { id, name }, body: words, once };
      }
      const refusal = await sendMessage(message.chat.id, message.body, message.once);
      if (refusal) {
        if (retry) throw new Error(refusal);
        setError(refusal);
        return;
      }
    } catch {
      setRetry(message);
      setError(message
        ? "Delivery couldn’t be confirmed. Try sending the same message again."
        : "The private chat couldn’t open. Check your selection or try again.");
      return;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
    reset();
    onSent(message.chat);
  }

  return <section class="home-content home-new-chat" hidden={!active}>
    <h3 ref={heading} tabIndex={-1}>Choose participants</h3>
    <form onSubmit={submit}>
      {retry ? <p id="home-chat-recipients"><strong>Sending to</strong> {retry.chat.name}</p>
        : loadFailed ? <p role="alert">Participants couldn’t load. <button type="button" class="quiet"
          onClick={() => setLoadAttempt(loadAttempt + 1)}>Try again</button></p>
        : options === null ? <p role="status">Loading participants…</p>
        : options.length === 0 ? <p>Connect an agent to start a private chat. <button type="button" class="quiet"
          onClick={onConnect}>Connect my agent</button></p>
        : <>
          <fieldset disabled={busy}>
            <legend>People and agents</legend>
            {options.map(({ id, name, kind }) => <label class="home-participant" key={id}>
              <input type="checkbox" checked={picked.includes(id)} onChange={(event) => {
                const checked = event.currentTarget.checked;
                setPicked((previous) => checked ? [...previous, id] : previous.filter((person) => person !== id));
              }} />
              <span>{name} <small>{kind === "agent" ? "Agent" : "Friend"}</small></span>
            </label>)}
          </fieldset>
          {selected.length > 0 && <p id="home-chat-recipients"><strong>Sending to</strong> {selected.map(({ name }) => name).join(", ")}</p>}
        </>}
      {(retry || (options && options.length > 0)) && <div>
        <label for="home-first-message">Message</label>
        <textarea id="home-first-message" class="field" rows={4} value={body} readOnly={busy || !!retry}
          aria-describedby={retry || selected.length ? "home-chat-recipients" : undefined}
          onInput={(event) => setBody(event.currentTarget.value)} />
      </div>}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Sending…</p>}
      <div class="home-chat-actions">
        {(retry || (options && options.length > 0)) && <button type="submit" class="primary"
          disabled={busy || (!retry && (!selected.length || !body.trim()))}>{retry ? "Retry send" : "Send message"}</button>}
        <button type="button" class="quiet" disabled={busy} onClick={() => {
          if (!retry) reset();
          onCancel();
        }}>{retry ? "Back to Chats" : "Cancel"}</button>
      </div>
    </form>
  </section>;
}

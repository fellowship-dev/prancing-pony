import { useEffect, useState } from "preact/hooks";
import type { HomeChat } from "./home.tsx";
import { MessageComposer, type SendHomeMessage } from "./message-composer.tsx";

export interface Line {
  seq: number;
  nick: string;
  body: string;
}

export function ChatHistory({ chat, speakerNames, readMessages, sendMessage }: {
  chat: HomeChat;
  speakerNames?: ReadonlyMap<string, string>;
  readMessages(room: string, signal: AbortSignal): Promise<Line[]>;
  sendMessage: SendHomeMessage;
}) {
  const [lines, setLines] = useState<Line[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const load = new AbortController();
    void readMessages(chat.id, load.signal).then((messages) => {
      if (!load.signal.aborted) setLines(messages);
    }).catch(() => { if (!load.signal.aborted) setFailed(true); });
    return () => load.abort();
  }, [chat.id, attempt, readMessages]);

  function refresh() {
    setFailed(false);
    setAttempt((previous) => previous + 1);
  }

  return <section class="home-content" aria-label={chat.name}>
    {failed ? <p role="alert">This conversation couldn’t load. <button class="quiet" type="button" onClick={refresh}>Try again</button></p> : lines === null ? <p role="status">Loading conversation…</p>
      : lines.length === 0 ? <p>No messages yet.</p>
      : <ol class="home-history">{lines.map(({ seq, nick, body }) => <li key={seq}><strong>{speakerNames?.get(nick) ?? (/^(?:agent|home)-[a-f0-9]+$/.test(nick) ? "Participant" : nick)}</strong><p>{body}</p></li>)}</ol>}
    {!failed && lines !== null && <button type="button" class="quiet" onClick={refresh}>Refresh messages</button>}
    <MessageComposer id="home-chat-message" ready={true} showMessage={true}
      resolveChat={() => chat} sendMessage={sendMessage} onSent={refresh} />
  </section>;
}

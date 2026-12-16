import type { ComponentChildren } from "preact";
import { useRef, useState } from "preact/hooks";
import type { HomeChat } from "./home.tsx";

export type SendHomeMessage = (room: string, body: string, once: string) => Promise<string | void>;

interface PendingMessage {
  chat: HomeChat;
  body: string;
  once: string;
}

interface MessageComposerProps {
  id: string;
  ready: boolean;
  showMessage: boolean;
  resolveChat(): HomeChat | Promise<HomeChat>;
  sendMessage: SendHomeMessage;
  onSent(chat: HomeChat): void;
  onCancel?(keepDraft: boolean): void;
  onOpenChat?(chat: HomeChat): void;
  recipientsId?: string;
  children?(busy: boolean, pending: HomeChat | null): ComponentChildren;
}

export function MessageComposer({ id, ready, showMessage, resolveChat, sendMessage, onSent, onCancel, onOpenChat, recipientsId, children }: MessageComposerProps) {
  const [body, setBody] = useState("");
  const [pending, setPending] = useState<PendingMessage | null>(null);
  const [refusedRetry, setRefusedRetry] = useState<HomeChat | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);

  const conversationToCheck = pending?.chat ?? refusedRetry;

  function discard() {
    setBody("");
    setPending(null);
    setRefusedRetry(null);
    setError("");
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const words = body.trim();
    if (submitting.current || (!pending && (!ready || !words))) return;
    submitting.current = true;
    setBusy(true);
    setRefusedRetry(null);
    setError("");
    let message = pending;
    try {
      message ??= { chat: await resolveChat(), body: words, once: crypto.randomUUID() };
      const refusal = await sendMessage(message.chat.id, message.body, message.once);
      if (refusal) {
        setPending(null);
        setRefusedRetry(pending?.chat ?? null);
        setError(pending ? refusal + " Check the conversation before sending again. Your earlier attempt may have arrived." : refusal);
        return;
      }
    } catch {
      setPending(message);
      setError(message
        ? "Delivery couldn’t be confirmed. Retry the same message or check the conversation before sending again."
        : "The private chat couldn’t open. Check your selection or try again.");
      return;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
    discard();
    onSent(message.chat);
  }

  return <form class="home-composer" onSubmit={submit}>
    {children?.(busy, pending?.chat ?? null)}
    {(pending || showMessage) && <div>
      <label for={id}>Message</label>
      <textarea id={id} class="field" rows={4} value={body} readOnly={busy || !!pending}
        aria-describedby={pending || ready ? recipientsId : undefined}
        onInput={(event) => setBody(event.currentTarget.value)} />
    </div>}
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Sending…</p>}
    <div class="home-chat-actions">
      {(pending || showMessage) && <button type="submit" class="primary"
        disabled={busy || (!pending && (!ready || !body.trim()))}>{pending ? "Retry send" : "Send message"}</button>}
      {onCancel && <button type="button" class="quiet" disabled={busy} onClick={() => {
        if (!pending) discard();
        onCancel(!!pending);
      }}>{pending ? "Back to Chats" : "Cancel"}</button>}
      {(!onOpenChat && (pending || error)) && <button type="button" class="quiet" disabled={busy}
        onClick={discard}>Discard draft</button>}
      {onOpenChat && conversationToCheck && <button type="button" class="quiet" disabled={busy} onClick={() => {
        discard();
        onOpenChat(conversationToCheck);
      }}>Discard draft and open chat</button>}
    </div>
  </form>;
}

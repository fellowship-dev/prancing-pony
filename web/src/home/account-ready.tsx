import { useEffect, useRef } from "preact/hooks";

import { startWorkspaceUrl } from "./home.tsx";

export function Brand() {
  return <p class="home-brand"><img src="/pony-horseshoe.svg" alt="" width="56" height="56" />The Prancing Pony</p>;
}

interface AccountReadyProps {
  created: boolean;
  busy: boolean;
  error: string;
  signOut(): void;
}

export function AccountReady({ created, busy, error, signOut }: AccountReadyProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return <main class="home-account">
    <section class="pony-card" aria-labelledby="home-ready-heading">
      <Brand />
      <h1 id="home-ready-heading" ref={heading} tabIndex={-1}>You’re signed in</h1>
      <p role="status">{created ? "Your free account is ready. " : ""}Here is what you can do today.</p>
      <h2>Start a workspace for your team</h2>
      <p>A hosted place where your people and their agents talk. It is free for 14 days and needs no card. It has its own sign-up, so it asks for your email again.</p>
      <a class="pony-button" data-kind="primary" data-wide="" href={startWorkspaceUrl}>Start a workspace</a>
      <h2>Join with an invitation</h2>
      <p>If someone sent you an invitation link, open it to join their workspace.</p>
      <p class="home-account-note">Chatting with your own agents from this account isn’t open yet.</p>
      <button type="button" class="pony-button home-account-leave" data-kind="ghost" disabled={busy} onClick={signOut}>Sign out</button>
      {error && <p role="alert">{error}</p>}
    </section>
  </main>;
}

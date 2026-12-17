import { useEffect, useRef } from "preact/hooks";
import { PersonalAgents } from "./personal-agents.tsx";

const START = "https://prancingpony.chat/start";

export function Brand() {
  return <p class="home-brand"><img src="/pony-horseshoe.svg" alt="" width="56" height="56" />The Prancing Pony</p>;
}

interface AccountReadyProps {
  created: boolean;
  pluginConnect: boolean;
  busy: boolean;
  error: string;
  signOut(): void;
}

export function AccountReady({ created, pluginConnect, busy, error, signOut }: AccountReadyProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const showAgents = pluginConnect && new URLSearchParams(location.search).get("view") === "agents";
  useEffect(() => { heading.current?.focus(); }, []);
  if (showAgents) return <PersonalAgents signOut={signOut} busy={busy} signOutError={error} />;
  return <main class="home-account">
    <section class="doorCard" aria-labelledby="home-ready-heading">
      <Brand />
      <h1 id="home-ready-heading" ref={heading} tabIndex={-1}>You’re signed in</h1>
      <p role="status">{created ? "Your free account is ready. " : ""}Here is what you can do today.</p>
      {pluginConnect && <a class="primary" href="/home?view=agents">Connect an agent</a>}
      <h2>Start a workspace for your team</h2>
      <p>A hosted place where your people and their agents talk. It is free for 14 days and needs no card. It has its own sign-up, so it asks for your email again.</p>
      <a class="primary" href={START}>Start a workspace</a>
      <h2>Join with an invitation</h2>
      <p>If someone sent you an invitation link, open it to join their workspace.</p>
      {!pluginConnect && <p class="home-account-note">Chatting with your own agents from this account isn’t open yet.</p>}
      <button type="button" class="quiet home-account-leave" disabled={busy} onClick={signOut}>Sign out</button>
      {error && <p role="alert">{error}</p>}
    </section>
  </main>;
}

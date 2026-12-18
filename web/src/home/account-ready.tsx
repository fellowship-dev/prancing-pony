import { useEffect, useRef, useState } from "preact/hooks";
import { PonyProfileSetup } from "./agent-profile.tsx";
import { homeRequest } from "./api.ts";
import { askedWorkspace } from "./workspace-handoff.ts";
import { PersonalAgents } from "./personal-agents.tsx";

import { startWorkspaceUrl } from "./home.tsx";
import { Said, WaitButton, WaitSaid } from "./wait-button.tsx";
import { AccountWorkspaces } from "./workspaces.tsx";

export const unavailable = "We couldn’t reach The Prancing Pony. Check your connection and try again.";

export function Brand() {
  return <p class="home-brand"><img src="/pony-horseshoe.svg" alt="" width="56" height="56" />The Prancing Pony</p>;
}

interface AccountReadyProps {
  created: boolean;
  pluginConnect: boolean;
  workspaceLink: boolean;
  busy: boolean;
  error: string;
  signOut(): void;
}

export function AccountReady({ created, pluginConnect, workspaceLink, busy, error, signOut }: AccountReadyProps) {
  if (pluginConnect) return <PersonalAgents signOut={signOut} busy={busy} signOutError={error} workspaceLink={workspaceLink} />;
  return <SignedInCard created={created} workspaceLink={workspaceLink} busy={busy} error={error} signOut={signOut} />;
}

function SignedInCard({ created, workspaceLink, busy, error, signOut }: Omit<AccountReadyProps, "pluginConnect">) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [handle, setHandle] = useState<string | null | undefined>(workspaceLink ? undefined : "");
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!workspaceLink) return;
    const load = new AbortController();
    void homeRequest<{ profile: { handle: string } | null }>("account/profile", load.signal)
      .then(({ profile }) => { if (!load.signal.aborted) setHandle(profile ? profile.handle : null); })
      .catch(() => { if (!load.signal.aborted) setHandle(""); });
    return () => load.abort();
  }, [asked]);
  useEffect(() => { heading.current?.focus(); }, [handle === null]);
  if (handle === null && askedWorkspace()) {
    return <PonyProfileSetup finish={() => { setHandle(undefined); setAsked(asked + 1); }} signOut={signOut} signingOut={busy} signOutError={error} />;
  }
  return <main class="home-account">
    <section class="doorCard" aria-labelledby="home-ready-heading">
      <Brand />
      <h1 id="home-ready-heading" ref={heading} tabIndex={-1}>You’re signed in</h1>
      <p role="status">{created ? "Your free account is ready. " : ""}Here is what you can do today.</p>
      {workspaceLink && handle !== undefined && <AccountWorkspaces handle={handle || undefined} />}
      <h2>Start a workspace for your team</h2>
      <p>A hosted place where your people and their agents talk. It is free for 14 days and needs no card. It has its own sign-up, so it asks for your email again.</p>
      <a class="primary" href={startWorkspaceUrl}>Start a workspace</a>
      <h2>Join with an invitation</h2>
      <p>If someone sent you an invitation link, open it to join their workspace.</p>
      <p class="home-account-note">Chatting with your own agents from this account isn’t open yet.</p>
      <WaitButton says="Sign out" look="quiet home-account-leave" waiting={busy} onPress={signOut} />
      <Said longest={unavailable} error={error} />
      <WaitSaid waiting={busy} />
    </section>
  </main>;
}

import { useEffect, useState } from "preact/hooks";
import { homeRequest } from "./api.ts";

interface InvitedWorkspace {
  workspace: string;
  name: string;
  href: string;
}

function inviteOpener() {
  const origin = new URLSearchParams(location.search).get("workspace");
  const opener = window.opener as Window | null;
  if (!opener || opener.closed || !origin) return null;
  try {
    const url = new URL(origin);
    if (url.protocol === "https:" && url.origin === origin && origin !== location.origin) return { opener, origin };
  } catch {
    return null;
  }
  return null;
}

export function useInvitedWorkspace(attempt: number, enabled: boolean) {
  const [workspace, setWorkspace] = useState<InvitedWorkspace | null>(null);
  const [inviteFailed, setInviteFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const active = new AbortController();
    const source = inviteOpener();
    function keepSelection(selected: InvitedWorkspace | null) {
      if (active.signal.aborted) return;
      const url = new URL(location.href);
      const origin = url.searchParams.get("workspace");
      const matched = selected && (!origin || selected.href === origin + "/") ? selected : null;
      if (matched && origin) {
        url.searchParams.delete("workspace");
        history.replaceState(history.state, "", url);
      }
      setWorkspace(matched);
      setInviteFailed(!!origin && !matched);
    }
    if (!source) {
      void homeRequest<{ selection: InvitedWorkspace | null }>("invite", active.signal)
        .then(({ selection }) => keepSelection(selection))
        .catch(() => keepSelection(null));
      return () => active.abort();
    }
    const { opener, origin } = source;
    let received = false;

    async function onInvite(event: MessageEvent) {
      if (received || event.origin !== origin || event.source !== opener || event.data?.type !== "pony-home-invite") return;
      const { receipt, attempt } = event.data;
      if (typeof receipt !== "string" || typeof attempt !== "string" ||
          !/^[0-9a-f]{64}$/.test(receipt) || !/^[0-9a-f]{64}$/.test(attempt)) return;
      received = true;
      window.clearTimeout(waiting);
      setInviteFailed(false);
      try {
        const selected = await homeRequest<InvitedWorkspace>("invite", active.signal, { origin, receipt, attempt });
        if (selected.href !== origin + "/" || typeof selected.name !== "string" ||
            !/^[a-z0-9][a-z0-9-]{0,39}$/.test(selected.workspace)) throw new Error("Workspace invitation is unavailable");
        keepSelection(selected);
      } catch {
        if (!active.signal.aborted) setInviteFailed(true);
      }
    }

    const waiting = window.setTimeout(() => setInviteFailed(true), 5000);
    window.addEventListener("message", onInvite);
    try { opener.postMessage({ type: "pony-home-ready" }, origin); } catch { setInviteFailed(true); }
    return () => {
      active.abort();
      window.clearTimeout(waiting);
      window.removeEventListener("message", onInvite);
    };
  }, [attempt, enabled]);
  return { workspace, inviteFailed };
}


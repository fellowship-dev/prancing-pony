const OPAQUE = /^[0-9a-f]{64}$/;
const WAIT_MS = 5000;

export interface WorkspaceTab {
  opener: Window;
  origin: string;
}

export interface WorkspaceHandoff {
  origin: string;
  receipt: string;
  attempt: string;
}

export const askedWorkspace = (): string | null => new URLSearchParams(location.search).get("workspace");

export function workspaceTab(): WorkspaceTab | null {
  const origin = askedWorkspace();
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

export function forgetAskedWorkspace(): void {
  const url = new URL(location.href);
  if (!url.searchParams.has("workspace")) return;
  url.searchParams.delete("workspace");
  history.replaceState(history.state, "", url);
}

export function receiveHandoff({ opener, origin }: WorkspaceTab, received: (handoff: WorkspaceHandoff) => void, silent: () => void): () => void {
  let done = false;
  function onMessage(event: MessageEvent) {
    if (done || event.origin !== origin || event.source !== opener || event.data?.type !== "pony-home-invite") return;
    const { receipt, attempt } = event.data;
    if (typeof receipt !== "string" || typeof attempt !== "string" || !OPAQUE.test(receipt) || !OPAQUE.test(attempt)) return;
    done = true;
    window.clearTimeout(waiting);
    received({ origin, receipt, attempt });
  }
  const waiting = window.setTimeout(silent, WAIT_MS);
  window.addEventListener("message", onMessage);
  try { opener.postMessage({ type: "pony-home-ready" }, origin); } catch { silent(); }
  return () => {
    window.clearTimeout(waiting);
    window.removeEventListener("message", onMessage);
  };
}

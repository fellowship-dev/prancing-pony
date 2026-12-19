import { useEffect, useState } from "preact/hooks";
import { homeRequest } from "./api.ts";
import { askedWorkspace, forgetAskedWorkspace, receiveHandoff, workspaceTab } from "./workspace-handoff.ts";

export interface InvitedWorkspace {
  workspace: string;
  name: string;
  href: string;
  room?: string;
}

function returnsToWorkspace(selected: InvitedWorkspace, origin: string): boolean {
  try {
    const expected = new URL("/", origin);
    if (selected.room !== undefined) {
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(selected.room)) return false;
      expected.searchParams.set("room", selected.room);
    }
    return selected.href === expected.href;
  } catch {
    return false;
  }
}

export function useInvitedWorkspace(attempt: number, enabled: boolean) {
  const [workspace, setWorkspace] = useState<InvitedWorkspace | null>(null);
  const [inviteFailed, setInviteFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const active = new AbortController();
    const source = workspaceTab();
    function keepSelection(selected: InvitedWorkspace | null) {
      if (active.signal.aborted) return;
      const origin = askedWorkspace();
      const matched = selected && (!origin || returnsToWorkspace(selected, origin)) ? selected : null;
      if (matched && origin) forgetAskedWorkspace();
      setWorkspace(matched);
      setInviteFailed(!!origin && !matched);
    }
    if (!source) {
      void homeRequest<{ selection: InvitedWorkspace | null }>("invite", active.signal)
        .then(({ selection }) => keepSelection(selection))
        .catch(() => keepSelection(null));
      return () => active.abort();
    }
    const stop = receiveHandoff(source, async ({ origin, receipt, attempt }) => {
      setInviteFailed(false);
      try {
        const selected = await homeRequest<InvitedWorkspace>("invite", active.signal, { origin, receipt, attempt });
        if (!returnsToWorkspace(selected, origin) || typeof selected.name !== "string" ||
            !/^[a-z0-9][a-z0-9-]{0,39}$/.test(selected.workspace)) throw new Error("Workspace invitation is unavailable");
        keepSelection(selected);
      } catch {
        if (!active.signal.aborted) setInviteFailed(true);
      }
    }, () => setInviteFailed(true));
    return () => { active.abort(); stop(); };
  }, [attempt, enabled]);
  return { workspace, inviteFailed };
}

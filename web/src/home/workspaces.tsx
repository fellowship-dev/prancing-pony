import { useEffect, useRef, useState } from "preact/hooks";
import { HomeRequestError, homeRequest } from "./api.ts";
import { askedWorkspace, forgetAskedWorkspace, receiveHandoff, workspaceTab, type WorkspaceHandoff } from "./workspace-handoff.ts";

const path = "account/workspaces";

interface OfferedWorkspace {
  workspace: string;
  name: string;
  href: string;
  holder: string;
  as: string;
}

interface KeptWorkspace {
  workspace: string;
  name: string;
  href: string | null;
  holder: string;
  as: string;
  status: "member" | "left" | "unavailable";
}

const rowKey = ({ workspace, holder }: KeptWorkspace) => workspace + "\n" + holder;

function offered(answer: OfferedWorkspace, origin: string): OfferedWorkspace {
  if (answer.href !== origin + "/" || typeof answer.name !== "string" || !answer.name ||
      typeof answer.as !== "string" || !answer.as) throw new Error("The workspace answered with something else.");
  return answer;
}

export function AccountWorkspaces({ handle, listed = true }: { handle?: string | undefined; listed?: boolean }) {
  const [kept, setKept] = useState<KeptWorkspace[]>([]);
  const [listFailed, setListFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [asking, setAsking] = useState<"waiting" | "failed" | null>(() => askedWorkspace() ? "waiting" : null);
  const [round, setRound] = useState(0);
  const [offer, setOffer] = useState<{ handoff: WorkspaceHandoff; workspace: OfferedWorkspace } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const question = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const load = new AbortController();
    setListFailed(false);
    void homeRequest<{ workspaces: KeptWorkspace[] }>(path, load.signal).then(({ workspaces }) => {
      if (!load.signal.aborted) setKept(Array.isArray(workspaces) ? workspaces : []);
    }).catch(() => {
      if (!load.signal.aborted) setListFailed(true);
    });
    return () => load.abort();
  }, [revision]);

  useEffect(() => {
    if (!askedWorkspace()) return;
    const tab = workspaceTab();
    if (!tab) {
      setAsking("failed");
      return;
    }
    const active = new AbortController();
    const stop = receiveHandoff(tab, async (handoff) => {
      try {
        const workspace = offered(await homeRequest<OfferedWorkspace>(path + "/review", active.signal, handoff), handoff.origin);
        if (active.signal.aborted) return;
        setOffer({ handoff, workspace });
        setAsking(null);
      } catch {
        if (!active.signal.aborted) setAsking("failed");
      }
    }, () => setAsking("failed"));
    return () => {
      active.abort();
      stop();
    };
  }, [round]);

  useEffect(() => { if (offer) question.current?.focus(); }, [offer]);
  useEffect(() => {
    setNotice("");
    setProblem("");
  }, [listed]);

  const act = async (task: () => Promise<void>, failed: string) => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    setNotice("");
    try {
      await task();
    } catch (error) {
      if (offer && error instanceof HomeRequestError && error.status === 409) {
        setOffer(null);
        setAsking("failed");
      } else setProblem(failed);
    } finally {
      setBusy(false);
    }
  };

  const add = () => act(async () => {
    if (!offer) return;
    const added = offered(await homeRequest<OfferedWorkspace>(path + "/add", undefined, offer.handoff), offer.handoff.origin);
    forgetAskedWorkspace();
    setOffer(null);
    setNotice(added.name + " is on your account.");
    setRevision((previous) => previous + 1);
  }, "We couldn’t add this workspace. Try again.");

  const remove = (row: KeptWorkspace) => act(async () => {
    await homeRequest<{ removed: boolean }>(path + "/remove", undefined, { workspace: row.workspace, holder: row.holder });
    setRemoving(null);
    setNotice(row.name + " is off your account.");
    setRevision((previous) => previous + 1);
  }, "We couldn’t remove this workspace. Try again.");

  const close = () => {
    forgetAskedWorkspace();
    setOffer(null);
    setAsking(null);
    setProblem("");
  };

  const list = listed ? kept : [];
  if (!asking && !offer && !notice && !problem && !list.length && !(listed && listFailed)) return null;
  return <section class="account-workspaces" aria-label="Your workspaces">
    {asking === "waiting" && <p role="status">Checking with the workspace…</p>}
    {asking === "failed" && <div class="account-workspace-ask" role="alert">
      <p>This workspace couldn’t be added from here. If its tab is still open, go back to it and press Continue to The Prancing Pony again. Your place in the workspace is not affected.</p>
      <div class="account-workspace-actions">
        <button type="button" class="quiet" onClick={() => { setAsking("waiting"); setRound(round + 1); }}>Check again</button>
        <button type="button" class="quiet" onClick={close}>Close this message</button>
      </div>
    </div>}
    {offer && <div class="account-workspace-ask">
      <h2 ref={question} tabIndex={-1}>Add {offer.workspace.name} to your account?</h2>
      <p>You are <strong>{offer.workspace.as}</strong> in {offer.workspace.name}. It will be listed on this account{handle ? <>, <strong>@{handle}</strong></> : null}.</p>
      <p class="account-workspace-note">Nothing else changes. No agent joins, and you stay a member either way.</p>
      <div class="account-workspace-actions">
        <button type="button" class="primary" disabled={busy} onClick={() => void add()}>Add {offer.workspace.name} to my account</button>
        <button type="button" class="quiet" disabled={busy} onClick={close}>Don’t add it</button>
      </div>
    </div>}
    {problem && <p role="alert">{problem}</p>}
    {notice && <p role="status">{notice}</p>}
    {listed && listFailed && <p role="alert">Your workspaces couldn’t load. <button type="button" class="quiet" onClick={() => setRevision(revision + 1)}>Load them again</button></p>}
    {list.length > 0 && <>
      <h2>Your workspaces</h2>
      <ul>{list.map((row) => <li key={rowKey(row)}>
        <p>{row.status === "left" ? <>You are no longer a member of <strong>{row.name}</strong>.</>
          : <>{row.status === "unavailable" ? "We couldn’t check this workspace right now. " : ""}You joined <strong>{row.name}</strong> as <strong>{row.as}</strong>.</>}</p>
        {removing === rowKey(row) ? <div class="account-workspace-actions">
          <p>Remove {row.name} from your account?{row.status === "left" ? "" : " You stay a member there. Adding it back needs a new invitation."}</p>
          <button type="button" class="quiet" disabled={busy} onClick={() => void remove(row)}>Remove {row.name}</button>
          <button type="button" class="quiet" disabled={busy} onClick={() => setRemoving(null)}>Keep it</button>
        </div> : <div class="account-workspace-actions">
          {row.href && row.status !== "left" && <a href={row.href} target="_blank" rel="noopener noreferrer">Open {row.name}</a>}
          <button type="button" class="quiet" onClick={() => setRemoving(rowKey(row))}>Remove from my account</button>
        </div>}
      </li>)}</ul>
    </>}
  </section>;
}

import { useEffect, useRef, useState } from "preact/hooks";
import { HomeRequestError, homeRequest } from "./api.ts";
import { WaitButton } from "./wait-button.tsx";
import { askedWorkspace, forgetAskedWorkspace, receiveHandoff, workspaceTab, type WorkspaceHandoff } from "./workspace-handoff.ts";

const path = "account/workspaces";

interface OfferedWorkspace {
  workspace: string;
  name: string;
  href: string;
  holder: string;
  as: string;
  linked?: boolean;
}

interface KeptWorkspace {
  workspace: string;
  name: string;
  href: string | null;
  holder: string;
  as: string;
  status: "member" | "left" | "unlinked" | "unavailable";
}

type Refusal = "silent" | "used" | "gone" | "unreached";
type Asking = "waiting" | Refusal | null;

const refusals: Record<Refusal, string> = {
  silent: "The workspace’s tab didn’t answer. If it is still open, go back to it and press Continue to The Prancing Pony again.",
  used: "That tab already added the workspace to another account, so it can’t be added to this one. Sign in to that account to see it.",
  gone: "This workspace can no longer be added from that tab. Adding it needs a new invitation. Your place in the workspace is not affected.",
  unreached: "We couldn’t reach the workspace. Check again in a minute.",
};

const rowKey = ({ workspace, holder }: KeptWorkspace) => workspace + "\n" + holder;
const refusalOf = (error: unknown): Refusal =>
  error instanceof HomeRequestError && error.status === 409 ? (error.reason === "used" ? "used" : "gone") : "unreached";

function offered(answer: OfferedWorkspace, origin: string): OfferedWorkspace {
  if (answer.href !== origin + "/" || typeof answer.name !== "string" || !answer.name ||
      typeof answer.as !== "string" || !answer.as) throw new Error("The workspace answered with something else.");
  return answer;
}

export function AccountWorkspaces({ handle, listed = true }: { handle?: string | undefined; listed?: boolean }) {
  const [kept, setKept] = useState<KeptWorkspace[]>([]);
  const [listFailed, setListFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [asking, setAsking] = useState<Asking>(() => askedWorkspace() ? "waiting" : null);
  const [round, setRound] = useState(0);
  const [offer, setOffer] = useState<{ handoff: WorkspaceHandoff; workspace: OfferedWorkspace } | null>(null);
  const [doing, setDoing] = useState<"" | "add" | "remove" | "anyway">("");
  const busy = doing !== "";
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [unreached, setUnreached] = useState(false);
  const [focus, setFocus] = useState<"" | "said" | "page" | "removal" | "row">("");
  const listLoad = useRef<AbortController>(null);
  const question = useRef<HTMLHeadingElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const removal = useRef<HTMLParagraphElement>(null);
  const lastRow = useRef("");
  const section = useRef<HTMLElement>(null);

  useEffect(() => {
    const load = new AbortController();
    listLoad.current = load;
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
      setAsking("silent");
      return;
    }
    const active = new AbortController();
    const stop = receiveHandoff(tab, async (handoff) => {
      try {
        const workspace = offered(await homeRequest<OfferedWorkspace>(path + "/review", active.signal, handoff), handoff.origin);
        if (active.signal.aborted) return;
        setAsking(null);
        if (workspace.linked === true) {
          forgetAskedWorkspace();
          setNotice(workspace.name + " is already on your account.");
          setFocus("said");
        } else setOffer({ handoff, workspace });
      } catch (error) {
        if (!active.signal.aborted) setAsking(refusalOf(error));
      }
    }, () => setAsking("silent"));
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
  useEffect(() => {
    if (!focus) return;
    const row = [...(section.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])].find((one) => one.dataset.row === lastRow.current);
    const target = focus === "said" ? said.current : focus === "removal" ? removal.current
      : focus === "row" ? row?.querySelector<HTMLElement>("button") : document.querySelector<HTMLElement>("main h1");
    target?.focus();
    setFocus("");
  }, [focus]);

  const act = async (what: "add" | "remove" | "anyway", task: () => Promise<void>, failed: (error: unknown) => void) => {
    if (busy) return;
    setDoing(what);
    setProblem("");
    setNotice("");
    try {
      await task();
    } catch (error) {
      failed(error);
    } finally {
      setDoing("");
    }
  };

  const add = () => act("add", async () => {
    if (!offer) return;
    const added = offered(await homeRequest<OfferedWorkspace>(path + "/add", undefined, offer.handoff), offer.handoff.origin);
    forgetAskedWorkspace();
    setOffer(null);
    setNotice(added.name + " is on your account.");
    setFocus("said");
    setRevision((previous) => previous + 1);
  }, (error) => {
    if (error instanceof HomeRequestError && error.status === 409) {
      setOffer(null);
      setAsking(refusalOf(error));
    } else setProblem(error instanceof HomeRequestError && error.status === 401
      ? "You were signed out before this was kept. Sign in again, then press the button once more."
      : "We couldn’t add this workspace. Try again.");
  });

  const remove = (row: KeptWorkspace, anyway = false) => act(anyway ? "anyway" : "remove", async () => {
    const answer = await homeRequest<{ removed: boolean; pending?: boolean; reason?: string }>(path + "/remove", undefined,
      { workspace: row.workspace, holder: row.holder, ...(anyway ? { anyway: true } : {}) });
    listLoad.current?.abort();
    setKept((previous) => previous.filter((one) => rowKey(one) !== rowKey(row)));
    setRemoving(null);
    setUnreached(false);
    setNotice(answer.reason === "gone" ? row.name + " is no longer available here, so it has been removed from your account."
      : answer.pending === true ? row.name + " is off your account. The workspace is told as soon as it can be reached."
      : row.name + " is off your account.");
    setFocus("said");
    setRevision((previous) => previous + 1);
  }, (error) => {
    const away = error instanceof HomeRequestError && error.status === 503;
    setUnreached(away);
    if (away) setRevision((previous) => previous + 1);
    setProblem(away ? `We couldn’t reach ${row.name}, so it is still on your account.` : "We couldn’t remove this workspace. Try again.");
  });

  const close = () => {
    forgetAskedWorkspace();
    setOffer(null);
    setAsking(null);
    setProblem("");
    setFocus("page");
  };

  const list = listed ? kept : [];
  if (!asking && !offer && !notice && !problem && !list.length && !(listed && listFailed)) return null;
  return <section class="account-workspaces" aria-label="Your workspaces" ref={section}>
    {asking === "waiting" && <p role="status">Checking with the workspace…</p>}
    {asking && asking !== "waiting" && <div class="account-workspace-ask" role="alert">
      <p>{refusals[asking]}</p>
      <div class="account-workspace-actions">
        {(asking === "silent" || asking === "unreached") &&
          <button type="button" class="quiet" onClick={() => { setAsking("waiting"); setRound(round + 1); }}>Check again</button>}
        <button type="button" class="quiet" onClick={close}>Close this message</button>
      </div>
    </div>}
    {offer && <div class="account-workspace-ask">
      <h2 ref={question} tabIndex={-1}>Add {offer.workspace.name} to your account?</h2>
      <p>You are <strong>{offer.workspace.as}</strong> in {offer.workspace.name}. It will be listed on this account{handle ? <>, <strong>@{handle}</strong></> : null}.</p>
      <p class="account-workspace-note">Nothing else changes. No agent joins, and you stay a member either way.</p>
      <div class="account-workspace-actions">
        <WaitButton says={"Add " + offer.workspace.name + " to my account"} kind="primary" wide waiting={doing === "add"} blocked={busy} onPress={() => void add()} />
        <button type="button" class="quiet" disabled={busy} onClick={close}>Don’t add it</button>
      </div>
    </div>}
    {problem && <p role="alert">{problem}</p>}
    {notice && <p role="status" ref={said} tabIndex={-1}>{notice}</p>}
    {listed && listFailed && <p role="alert">Your workspaces couldn’t load. <button type="button" class="quiet" onClick={() => setRevision(revision + 1)}>Load them again</button></p>}
    {list.length > 0 && <>
      <h2>Your workspaces</h2>
      <ul>{list.map((row) => <li key={rowKey(row)} data-row={rowKey(row)}>
        <p>{row.status === "left" ? <>You are no longer a member of <strong>{row.name}</strong>.</>
          : row.status === "unlinked" ? <><strong>{row.name}</strong> has already taken this account off its side. You are still a member there. Remove it here to finish.</>
          : <>{row.status === "unavailable" ? "We couldn’t check this workspace right now. " : ""}You joined <strong>{row.name}</strong> as <strong>{row.as}</strong>.</>}</p>
        {removing === rowKey(row) ? <div class="account-workspace-actions">
          <p ref={removal} tabIndex={-1}>Remove {row.name} from your account?{row.status === "left" ? "" : " You stay a member there. Adding it back needs a new invitation."}</p>
          <WaitButton says={unreached ? "Try removing " + row.name + " again" : "Remove " + row.name} kind="ghost" waiting={doing === "remove"} blocked={busy} onPress={() => void remove(row)} />
          {unreached && <WaitButton says="Remove from my account anyway" kind="ghost" waiting={doing === "anyway"} blocked={busy} onPress={() => void remove(row, true)} />}
          <button type="button" class="quiet" disabled={busy} onClick={() => { setRemoving(null); setUnreached(false); setProblem(""); setFocus("row"); }}>Keep it</button>
          {unreached && <p class="account-workspace-note">Removing it anyway takes it off your account now. The workspace is told as soon as it can be reached.</p>}
        </div> : <div class="account-workspace-actions">
          {row.href && row.status !== "left" && <a href={row.href} target="_blank" rel="noopener noreferrer">Open {row.name}</a>}
          <button type="button" class="quiet" onClick={() => { lastRow.current = rowKey(row); setRemoving(rowKey(row)); setUnreached(false); setFocus("removal"); }}>Remove from my account</button>
        </div>}
      </li>)}</ul>
    </>}
  </section>;
}

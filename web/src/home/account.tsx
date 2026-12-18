import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { AccountReady, Brand, unavailable } from "./account-ready.tsx";
import { Said, WaitButton, WaitSaid } from "./wait-button.tsx";

const pendingKey = "pony.home.challenge";
const refusedCode = "That code didn’t work. Type the code from the newest email, or ask for a new one.";
const spamNote = "Nothing yet? Look in your spam folder. If you asked more than once, use the newest email.";
const SITE = "https://prancingpony.chat";

interface Pending {
  id: string;
  email: string;
  expiresAt: number;
}

interface SignedInHome {
  accountId: string;
  pluginConnect: boolean;
  signupOnly: boolean;
  workspaceLink: boolean;
  pluginConnect: boolean;
  signupOnly: boolean;
  signOut(): void;
  signingOut: boolean;
  signOutError: string;
}

interface HomeAccountGateProps {
  children(session: SignedInHome): ComponentChildren;
  onSignedOut?(): void;
  accountOnly?: boolean;
}

function savedPending(next?: Pending | null): Pending | null {
  try {
    if (next) sessionStorage.setItem(pendingKey, JSON.stringify(next));
    else if (next === null) sessionStorage.removeItem(pendingKey);
    else {
      const kept = JSON.parse(sessionStorage.getItem(pendingKey) || "null");
      const whole = kept && typeof kept.id === "string" && typeof kept.email === "string" && Number.isFinite(kept.expiresAt);
      return whole ? { id: kept.id, email: kept.email, expiresAt: kept.expiresAt } : null;
    }
  } catch {
    return null;
  }
  return null;
}

function accountRequest(action: "session" | "code" | "verify" | "logout", body?: object) {
  return fetch("/api/home/account/" + action, {
    method: action === "session" ? "GET" : "POST",
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
}

async function readSession() {
  const response = await accountRequest("session");
  if (response.status === 401) return null;
  if (response.status !== 200) throw new Error(unavailable);
  const result = await response.json().catch(() => null);
  const accountId = result?.accountId;
  if (typeof accountId !== "string" || !accountId) throw new Error(unavailable);
  return { accountId: accountId as string, signupOnly: result?.signupOnly === true, pluginConnect: result?.pluginConnect === true,
    workspaceLink: result?.workspaceLink === true };
}

async function logout() {
  if ((await accountRequest("logout")).status !== 204) {
    throw new Error("We couldn’t sign you out. Try again.");
  }
}

async function requestError(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => null);
  return new Error(typeof body?.error === "string" ? body.error : fallback);
}

export function HomeAccountGate({ children, onSignedOut, accountOnly }: HomeAccountGateProps) {
  const [session, setSession] = useState<Awaited<ReturnType<typeof readSession>> | undefined>(undefined);
  const [pending, setPending] = useState(() => savedPending());
  const [expired, setExpired] = useState(false);
  const [askEmail, setAskEmail] = useState(false);
  const [doing, setDoing] = useState("");
  const [error, setError] = useState("");
  const [fieldInvalid, setFieldInvalid] = useState(false);
  const [notice, setNotice] = useState("");
  const [created, setCreated] = useState(false);
  const [stuck, setStuck] = useState(false);
  const running = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const said = useRef<HTMLDivElement>(null);
  const showCode = !!pending && !askEmail;
  const busy = doing !== "";

  const changePending = (next: Pending | null) => {
    savedPending(next);
    setPending(next);
  };

  const perform = async (what: string, task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setDoing(what);
    setError("");
    setFieldInvalid(false);
    setNotice("");
    try {
      await task();
    } catch (problem) {
      setError(problem instanceof TypeError || !(problem instanceof Error) ? unavailable : problem.message);
    } finally {
      running.current = false;
      setDoing("");
    }
  };

  const sessionNow = async () => {
    const verified = await readSession().catch((problem) => {
      setStuck(true);
      throw problem;
    });
    setStuck(false);
    return verified;
  };

  const checkSession = () => perform("session", async () => {
    const verified = await sessionNow();
    if (verified) changePending(null);
    setSession(verified);
  });

  const finishSignIn = async () => {
    const verified = await sessionNow();
    changePending(null);
    setSession(verified);
    if (!verified) throw new Error("That sign-in didn’t finish. Ask for a new code.");
  };

  useEffect(() => { void checkSession(); }, []);
  useEffect(() => {
    const left = pending ? pending.expiresAt - Date.now() : 1;
    setExpired(left <= 0);
    if (!pending || left <= 0) return;
    const timer = window.setTimeout(() => setExpired(true), left);
    return () => window.clearTimeout(timer);
  }, [pending]);
  useEffect(() => {
    if (session === null) field.current?.focus();
  }, [session, showCode]);
  useEffect(() => {
    if (error || notice) said.current?.scrollIntoView({ block: "nearest" });
  }, [error, notice]);

  const startOver = () => {
    changePending(null);
    setAskEmail(true);
  };

  const send = (address: string) => perform("code", async () => {
    let response = await accountRequest("code", { email: address });
    if (response.status === 401) {
      const result = await response.json().catch(() => null);
      if (result?.restart !== true) throw new Error(unavailable);
      await logout();
      response = await accountRequest("code", { email: address }).catch((problem) => {
        startOver();
        throw problem;
      });
      if (response.status !== 202) startOver();
    }
    if (response.status !== 202) {
      setFieldInvalid(!showCode && response.status === 400);
      throw await requestError(response, "We couldn’t send a code. Try again.");
    }
    const result = await response.json().catch(() => null);
    if (typeof result?.challengeId !== "string" || !result.challengeId || !Number.isFinite(result.expiresAt) || result.expiresAt <= 0) {
      throw new Error(unavailable);
    }
    if (showCode && field.current) field.current.value = "";
    changePending({ id: result.challengeId, email: address, expiresAt: result.expiresAt });
    setAskEmail(false);
    if (showCode) setNotice("New code sent. The older one no longer works.");
  });

  const verify = (code: string) => perform("verify", async () => {
    if (!pending || !/^\d{6}$/.test(code)) return;
    if (pending.expiresAt <= Date.now()) {
      setExpired(true);
      return;
    }
    const response = await accountRequest("verify", { challengeId: pending.id, code });
    if (response.status !== 200) {
      if (response.status === 401 || response.status === 429) {
        setFieldInvalid(true);
        if (field.current) field.current.value = "";
        field.current?.focus();
      }
      throw await requestError(response, "We couldn’t check that code. Try again.");
    }
    const answered = await response.json().catch(() => null);
    setCreated(answered?.created === true);
    await finishSignIn();
  });

  const signOut = () => void perform("leave", async () => {
    await logout();
    changePending(null);
    setAskEmail(false);
    setSession(null);
    setNotice("You’re signed out.");
    onSignedOut?.();
  });

  const changeCard = (toEmail: boolean) => {
    if (running.current) return;
    setError("");
    setNotice("");
    setFieldInvalid(false);
    setAskEmail(toEmail);
  };

  if (session?.signupOnly && !session.pluginConnect && !accountOnly) {
    return <AccountReady created={created} workspaceLink={session.workspaceLink} busy={busy} error={error} signOut={signOut} />;
  }
  if (session) return children({ accountId: session.accountId, pluginConnect: session.pluginConnect, signupOnly: session.signupOnly, workspaceLink: session.workspaceLink, signOut, signingOut: busy, signOutError: error });

  const messages = (help: string, longest: string) => <>
    <Said help={help} longest={longest} error={error} notice={session === null ? notice : ""} mark={said} />
    <WaitSaid waiting={session === null && busy} />
  </>;

  return (
    <main class="home-account">
      <section class="pony-card" aria-label="Account">
        <Brand />
        {session === undefined ? (
          stuck ? <WaitButton says="Try again" kind="primary" wide waiting={busy} onPress={checkSession} />
            : <p role="status">One moment…</p>
        ) : stuck ? (
          <WaitButton says="Check sign-in again" waits="Finishing sign-in…" kind="primary" wide waiting={busy}
            onPress={() => void perform("session", finishSignIn)} />
        ) : pending && !askEmail ? (
          <form key="code" method="post" aria-busy={busy} onSubmit={(event) => {
            event.preventDefault();
            if (field.current) void verify(field.current.value);
          }}>
            <h1>Check your email</h1>
            <p id="home-account-hint" aria-live="polite">
              {expired ? "That code has run out. Ask for a new one."
                : <>We sent a six-digit code to <strong>{pending.email}</strong>. It works for 10 minutes.</>}
            </p>
            <label for="home-sign-in-code">Six-digit code</label>
            <input id="home-sign-in-code" class="field" ref={field} type="text" inputMode="numeric" autocomplete="one-time-code"
              pattern="[0-9]{6}" maxLength={6} required readOnly={busy} disabled={expired}
              aria-invalid={fieldInvalid} aria-describedby="home-account-hint home-account-said" />
            {messages(spamNote, refusedCode)}
            <WaitButton says="Continue" kind="primary" wide submits waiting={doing === "verify"} blocked={busy || expired} />
            <WaitButton says="Send a new code" kind="ghost" waiting={doing === "code"} blocked={busy} onPress={() => void send(pending.email)} />
            <button type="button" class="pony-button" data-kind="ghost" disabled={busy} onClick={() => changeCard(true)}>Use a different email</button>
          </form>
        ) : (
          <form key="email" method="post" aria-busy={busy} onSubmit={(event) => {
            event.preventDefault();
            if (field.current) void send(field.current.value.trim());
          }}>
            <h1>Sign in or create a free account</h1>
            <label for="home-sign-in-email">Email address</label>
            <input id="home-sign-in-email" class="field" ref={field} type="email" autocomplete="email"
              autocapitalize="off" spellcheck={false} required readOnly={busy}
              aria-invalid={fieldInvalid} aria-describedby="home-account-said" />
            {messages(pending ? "We’ll email you a new code." : "We’ll email you a six-digit code.", unavailable)}
            <WaitButton says="Email me a code" kind="primary" wide submits waiting={doing === "code"} blocked={busy} />
            {pending && !expired && <button type="button" class="pony-button" data-kind="ghost" disabled={busy} onClick={() => changeCard(false)}>I already have a code</button>}
            <p class="home-account-note">
              The <a href={SITE + "/terms"}>terms</a> and <a href={SITE + "/privacy"}>privacy policy</a> apply. <a href={SITE}>About The Prancing Pony</a>
            </p>
          </form>
        )}
        {(session === undefined || stuck) && messages("", unavailable)}
      </section>
    </main>
  );
}

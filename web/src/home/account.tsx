import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

const challengeKey = "pony.home.challenge";
const unavailable = "Home is unavailable. Try again.";

interface SignedInHome {
  accountId: string;
  signOut(): void;
  signingOut: boolean;
  signOutError: string;
}

interface HomeAccountGateProps {
  children(session: SignedInHome): ComponentChildren;
  onSignedOut?(): void;
  accountOnly?: boolean;
}

function savedChallenge(next?: string): string {
  try {
    if (next === undefined) return sessionStorage.getItem(challengeKey) || "";
    if (next) sessionStorage.setItem(challengeKey, next);
    else sessionStorage.removeItem(challengeKey);
  } catch {
    return "";
  }
  return "";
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
  return { accountId: accountId as string, signupOnly: result?.signupOnly === true, pluginConnect: result?.pluginConnect === true };
}

async function logout() {
  if ((await accountRequest("logout")).status !== 204) {
    throw new Error("Couldn’t sign out. Try again.");
  }
}

async function requestError(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => null);
  return new Error(typeof body?.error === "string" ? body.error : fallback);
}

export function HomeAccountGate({ children, onSignedOut, accountOnly }: HomeAccountGateProps) {
  const [session, setSession] = useState<Awaited<ReturnType<typeof readSession>> | undefined>(undefined);
  const [challengeId, setChallengeId] = useState(() => savedChallenge());
  const [expiresAt, setExpiresAt] = useState(0);
  const [expired, setExpired] = useState(false);
  const [askEmail, setAskEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [codeInvalid, setCodeInvalid] = useState(false);
  const [notice, setNotice] = useState("");
  const running = useRef(false);
  const email = useRef("");
  const field = useRef<HTMLInputElement>(null);
  const showCode = !!challengeId && !askEmail;

  const changeChallenge = (id: string, expiry = 0) => {
    savedChallenge(id);
    setChallengeId(id);
    setExpiresAt(expiry);
    setExpired(expiry !== 0 && expiry <= Date.now());
  };

  const perform = async (task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setCodeInvalid(false);
    setNotice("");
    try {
      await task();
    } catch (problem) {
      setError(problem instanceof TypeError || !(problem instanceof Error) ? unavailable : problem.message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const checkSession = () => perform(async () => {
    const verified = await readSession();
    if (verified) changeChallenge("");
    setSession(verified);
  });

  useEffect(() => { void checkSession(); }, []);
  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);
  useEffect(() => {
    if (session === null) field.current?.focus();
  }, [session, showCode]);

  const send = (address: string) => perform(async () => {
    email.current = address;
    let response = await accountRequest("code", { email: address });
    if (response.status === 401) {
      const result = await response.json().catch(() => null);
      if (result?.restart !== true) throw new Error(unavailable);
      await logout();
      changeChallenge("");
      setAskEmail(true);
      response = await accountRequest("code", { email: address });
    }
    if (response.status !== 202) throw await requestError(response, "Couldn’t send a code. Try again.");
    const result = await response.json().catch(() => null);
    if (typeof result?.challengeId !== "string" || !result.challengeId || !Number.isFinite(result.expiresAt) || result.expiresAt <= 0) {
      throw new Error(unavailable);
    }
    if (showCode && field.current) field.current.value = "";
    changeChallenge(result.challengeId, result.expiresAt);
    setAskEmail(false);
    setNotice("Code sent.");
  });

  const verify = (code: string) => perform(async () => {
    if (!challengeId || !/^\d{6}$/.test(code)) return;
    if (expiresAt && expiresAt <= Date.now()) {
      setExpired(true);
      return;
    }
    const response = await accountRequest("verify", { challengeId, code });
    if (response.status !== 200) {
      setCodeInvalid(response.status === 401);
      throw await requestError(response, "Couldn’t sign in. Try again.");
    }
    changeChallenge("");
    const verified = await readSession();
    if (!verified) {
      setSession(null);
      throw new Error("That session ended. Ask for a new code.");
    }
    email.current = "";
    setSession(verified);
  });

  const signOut = () => void perform(async () => {
    await logout();
    email.current = "";
    changeChallenge("");
    setAskEmail(false);
    setSession(null);
    onSignedOut?.();
  });

  const enterEmail = () => {
    if (running.current) return;
    setError("");
    setNotice("");
    setAskEmail(true);
  };

  if (session?.signupOnly && !accountOnly) return <main class="home-account">
    <section class="doorCard" aria-label="Personal account">
      <h1>Your email is verified</h1>
      <p>Your free Pony account is ready.</p>
      {session.pluginConnect && <p><a href="/workspaces/agents">My Agents</a></p>}
      <button type="button" class="quiet" disabled={busy} onClick={signOut}>Sign out</button>
      {error && <p role="alert">{error}</p>}
    </section>
  </main>;
  if (session) return children({ accountId: session.accountId, signOut, signingOut: busy, signOutError: error });

  return (
    <main class="home-account">
      <section class="doorCard" aria-labelledby="home-account-heading">
        <h1 id="home-account-heading">Sign in to The Prancing Pony</h1>
        {session === undefined ? (
          error ? <button type="button" class="primary" onClick={checkSession}>Try again</button>
            : <p role="status">Checking your session…</p>
        ) : showCode ? (
          <form key="code" method="post" onSubmit={(event) => {
            event.preventDefault();
            if (field.current) void verify(field.current.value);
          }}>
            <p id="home-account-hint" aria-live="polite">
              {expired ? "Your code has expired. Ask for a new one." : "Enter the six-digit code from your email."}
            </p>
            <label for="home-sign-in-code">Sign-in code</label>
            <input id="home-sign-in-code" class="field" ref={field} type="text" inputMode="numeric" autocomplete="one-time-code"
              pattern="[0-9]{6}" maxLength={6} required readOnly={busy} disabled={expired}
              aria-invalid={codeInvalid} aria-describedby="home-account-hint home-account-error" />
            <button type="submit" class="primary" disabled={busy || expired}>Sign in</button>
            <button type="button" class="quiet" disabled={busy} onClick={() => {
              if (email.current) void send(email.current);
              else enterEmail();
            }}>Resend code</button>
            <button type="button" class="quiet" disabled={busy} onClick={enterEmail}>Use a different email</button>
          </form>
        ) : (
          <form key="email" method="post" onSubmit={(event) => {
            event.preventDefault();
            if (field.current) void send(field.current.value.trim());
          }}>
            <p>{challengeId ? "Enter your email to request a new code." : "We’ll email you a code to open your Home."}</p>
            <label for="home-sign-in-email">Email address</label>
            <input id="home-sign-in-email" class="field" ref={field} type="email" autocomplete="email"
              autocapitalize="off" spellcheck={false} required readOnly={busy} />
            <button type="submit" class="primary" disabled={busy}>Send code</button>
            {challengeId && !expired && <button type="button" class="quiet" disabled={busy} onClick={() => {
              if (running.current) return;
              setError("");
              setNotice("");
              setAskEmail(false);
            }}>Enter a code</button>}
          </form>
        )}
        <div role="status">{session === null && (busy ? "Working…" : notice)}</div>
        <div class="home-account-error" id="home-account-error" role="alert">{error}</div>
      </section>
    </main>
  );
}

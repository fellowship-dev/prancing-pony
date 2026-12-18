export class HomeRequestError extends Error {
  constructor(readonly status: number, readonly reason = "") { super("The Prancing Pony couldn’t load. Try again."); }
}

async function requestHome(path: string, signal: AbortSignal | undefined, input?: object, prefer?: string): Promise<Response> {
  const response = await fetch("/api/home/" + path, {
    method: input ? "POST" : "GET",
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...(input ? { headers: { "content-type": "application/json", ...(prefer ? { prefer } : {}) }, body: JSON.stringify(input) } : {}),
    signal: signal ?? null,
  });
  if (!response.ok) {
    const refusal = await response.json().catch(() => null);
    throw new HomeRequestError(response.status, typeof refusal?.reason === "string" ? refusal.reason : "");
  }
  return response;
}

export async function homeRequest<T>(path: string, signal: AbortSignal | undefined, input?: object): Promise<T> {
  return (await requestHome(path, signal, input)).json();
}

export async function startExistingHomeAgent<T extends { restoreAgentId?: string; phase: string }>(agentId: string, signal: AbortSignal): Promise<T> {
  try {
    const response = await requestHome("agents/start", signal, { agentId }, "return=minimal");
    void response.body?.cancel().catch(() => {});
  } catch (error) {
    // An upstream error can hide a committed setup. Read it back without repeating the POST.
    if (signal.aborted || (error instanceof HomeRequestError && error.status < 500)) throw error;
  }
  const { setup } = await homeRequest<{ setup: T | null }>("agents/setup", signal);
  if (setup?.restoreAgentId !== agentId || !["install", "approval", "approved"].includes(setup.phase)) {
    throw new Error("The requested agent setup is unavailable");
  }
  return setup;
}

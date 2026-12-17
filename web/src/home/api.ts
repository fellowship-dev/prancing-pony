export class HomeRequestError extends Error {
  constructor(readonly status: number) { super("The Prancing Pony couldn’t load. Try again."); }
}

export async function homeRequest<T>(path: string, signal: AbortSignal | undefined, input?: object): Promise<T> {
  const response = await fetch("/api/home/" + path, {
    method: input ? "POST" : "GET",
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...(input ? { headers: { "content-type": "application/json" }, body: JSON.stringify(input) } : {}),
    signal: signal ?? null,
  });
  if (!response.ok) throw new HomeRequestError(response.status);
  return response.json();
}

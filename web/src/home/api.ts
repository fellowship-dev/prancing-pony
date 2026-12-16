export async function homeRequest<T>(path: string, signal: AbortSignal, input?: object): Promise<T> {
  const response = await fetch("/api/home/" + path, {
    method: input ? "POST" : "GET",
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...(input ? { headers: { "content-type": "application/json" }, body: JSON.stringify(input) } : {}),
    signal,
  });
  if (!response.ok) throw new Error("Home couldn’t load. Try again.");
  return response.json();
}

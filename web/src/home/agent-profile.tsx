import { useEffect, useState } from "preact/hooks";

async function pictureForPony(photo: File): Promise<string> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(photo.type) || photo.size > 10 * 1024 * 1024) {
    throw new Error("Choose a JPEG, PNG, or WebP picture up to 10 MB.");
  }
  const image = await createImageBitmap(photo);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("We couldn’t open that picture.");
    const side = Math.min(image.width, image.height);
    context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 96, 96);
    const encoded = canvas.toDataURL("image/webp", 0.8);
    if (!encoded.startsWith("data:image/webp;base64,")) throw new Error("This browser couldn’t prepare the picture.");
    return encoded.slice("data:image/webp;base64,".length);
  } finally {
    image.close();
  }
}

export function ResumeAgentConnect({ request, signOut, signingOut, signOutError }: {
  request: string; signOut(): void; signingOut: boolean; signOutError: string;
}) {
  const setupProfile = new URLSearchParams(location.search).get("profile") === "1";
  const next = "/workspaces/agent?request=" + request;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!setupProfile) window.location.replace(next); }, [next]);
  if (setupProfile) return <main class="home-account"><section class="doorCard" aria-labelledby="pony-profile-heading">
    <img class="home-account-mark" src="/pony-horseshoe.svg" alt="" width="48" height="48" />
    <h1 id="pony-profile-heading">Your Pony profile</h1>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (busy || signingOut) return;
      const values = new FormData(event.currentTarget);
      const photo = values.get("picture");
      setBusy(true);
      setError("");
      try {
        const picture = photo instanceof File && photo.size ? await pictureForPony(photo) : undefined;
        const response = await fetch("/api/home/account/profile", { method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json" }, body: JSON.stringify({ handle: values.get("handle"), picture }) });
        if (!response.ok) {
          const result = await response.json().catch(() => null);
          throw new Error(result?.error ?? "We couldn’t save your profile. Try again.");
        }
        window.location.replace(next);
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : "We couldn’t save your profile. Try again.");
      } finally {
        setBusy(false);
      }
    }}>
      <label for="pony-profile-handle">Pony username</label>
      <input class="field" id="pony-profile-handle" name="handle" maxlength={32} required autocomplete="username" />
      <label for="pony-profile-picture">Profile picture (optional)</label>
      <input id="pony-profile-picture" name="picture" type="file" accept="image/jpeg,image/png,image/webp" />
      <button class="primary" type="submit" disabled={busy || signingOut}>Save profile</button>
    </form>
    <button class="quiet" type="button" disabled={busy || signingOut} onClick={() => {
      history.replaceState(null, "", "/home?connect=" + request);
      signOut();
    }}>Switch account</button>
    {(error || signOutError) && <p role="alert">{error || signOutError}</p>}
  </section></main>;
  return <main class="home-account"><section class="doorCard">
    <p role="status">Opening agent setup…</p>
  </section></main>;
}

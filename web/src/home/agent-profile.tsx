import { useEffect, useRef, useState } from "preact/hooks";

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
  useEffect(() => { if (!setupProfile) window.location.replace(next); }, [next]);
  if (setupProfile) return <PonyProfileSetup finish={() => window.location.replace(next)} signOut={() => {
    history.replaceState(null, "", "/home?connect=" + request);
    signOut();
  }} signingOut={signingOut} signOutError={signOutError} />;
  return <main class="home-account"><section class="pony-card">
    <p role="status">Opening agent setup…</p>
  </section></main>;
}

export function PonyProfileSetup({ finish, signOut, signingOut, signOutError }: {
  finish(): void; signOut(): void; signingOut: boolean; signOutError: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [photo, setPhoto] = useState("");
  const pictureInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo); }, [photo]);
  return <main class="home-account"><section class="pony-card" aria-labelledby="pony-profile-heading">
    <img class="home-account-mark" src="/pony-horseshoe.svg" alt="" width="48" height="48" />
    <h1 id="pony-profile-heading">Your profile</h1>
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
          headers: { "content-type": "application/json" }, body: JSON.stringify({ handle: String(values.get("handle")).trim().toLowerCase(), picture }) });
        if (!response.ok) {
          const result = await response.json().catch(() => null);
          throw new Error(result?.error ?? "We couldn’t save your profile. Try again.");
        }
        finish();
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : "We couldn’t save your profile. Try again.");
      } finally {
        setBusy(false);
      }
    }}>
      <label for="pony-profile-handle">Username</label>
      <input class="field" id="pony-profile-handle" name="handle" maxlength={32} required autocomplete="username" autoCapitalize="none" autoCorrect="off" spellcheck={false}
        aria-describedby="pony-profile-handle-help" />
      <p id="pony-profile-handle-help">This is your @name. Use 1–32 letters, numbers, dashes or underscores. Start with a letter or number.</p>
      <div class="home-profile-photo">
        <button type="button" class="home-profile-photo-edit" aria-label="Edit profile picture" onClick={() => pictureInput.current?.click()}>
          {photo ? <img class="home-connect-avatar" src={photo} alt="" width="84" height="84" /> : <span class="home-connect-avatar" aria-hidden="true">◯</span>}
          <span class="home-profile-edit-label">Edit</span>
        </button>
        <span>Profile picture (optional)</span>
        <input id="pony-profile-picture" ref={pictureInput} name="picture" type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(event) => {
          const selected = event.currentTarget.files?.[0];
          setPhoto(selected ? URL.createObjectURL(selected) : "");
        }} />
      </div>
      <button class="pony-button" data-kind="primary" data-wide="" type="submit" disabled={busy || signingOut}>Save profile</button>
    </form>
    <button class="pony-button" data-kind="ghost" type="button" disabled={busy || signingOut} onClick={() => {
      signOut();
    }}>Switch account</button>
    {(error || signOutError) && <p role="alert">{error || signOutError}</p>}
  </section></main>;
}

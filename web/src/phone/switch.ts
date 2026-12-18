import { store } from "../inns.ts";

const FLAG = "phone";

function askedInTheAddress(): string | null {
  const address = new URL(location.href);
  const asked = address.searchParams.get(FLAG);
  if (asked === null) return null;
  address.searchParams.delete(FLAG);
  history.replaceState(history.state, "", address.pathname + address.search + address.hash);
  return asked;
}

function switchedOn(): boolean {
  const asked = askedInTheAddress();
  if (asked === null) return store.get(FLAG) === "1";
  if (asked === "1") store.set(FLAG, "1");
  else store.drop(FLAG);
  return asked === "1";
}

export const phoneVersion = switchedOn();

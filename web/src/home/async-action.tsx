import type { Ref } from "preact";
import { useRef, useState } from "preact/hooks";
import { WaitButton, WaitSaid } from "./wait-button.tsx";

export function AsyncAction({ label, failure, run, primary, attemptId, buttonRef }: {
  label: string;
  failure: string;
  run(): void | Promise<void>;
  primary?: boolean;
  attemptId?: string;
  buttonRef?: Ref<HTMLButtonElement> | undefined;
}) {
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [failureKey, setFailureKey] = useState<string | undefined>(undefined);
  const actionKey = JSON.stringify([attemptId, label]);

  async function invoke() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFailureKey(undefined);
    try {
      await run();
    } catch {
      setFailureKey(actionKey);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <WaitButton buttonRef={buttonRef} says={label} waits="Working…" kind={primary ? "primary" : undefined} waiting={pending} onPress={() => void invoke()} />
      <WaitSaid waiting={pending} says="Working…" />
      {failureKey === actionKey && <p role="alert">{failure}</p>}
    </>
  );
}

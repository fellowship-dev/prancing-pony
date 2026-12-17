import { useRef, useState } from "preact/hooks";

export function AsyncAction({ label, failure, run, primary, attemptId }: {
  label: string;
  failure: string;
  run(): void | Promise<void>;
  primary?: boolean;
  attemptId?: string;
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
      <button type="button" class="pony-button" data-kind={primary ? "primary" : undefined} aria-disabled={pending || undefined} onClick={invoke}>
        {label}
      </button>
      {pending && <p role="status">Working…</p>}
      {failureKey === actionKey && <p role="alert">{failure}</p>}
    </>
  );
}

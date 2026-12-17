interface WaitButtonProps {
  says: string;
  waits?: string;
  look: string;
  submits?: boolean;
  waiting: boolean;
  blocked?: boolean;
  onPress?(): void;
}

export function WaitButton({ says, waits = "One moment…", look, submits, waiting, blocked, onPress }: WaitButtonProps) {
  return <button type={submits ? "submit" : "button"} class={look + " home-wait"} disabled={blocked && !waiting}
    aria-disabled={waiting} data-reserve={waiting ? says : waits} onClick={(event) => {
      if (waiting) event.preventDefault();
      else onPress?.();
    }}>{waiting ? waits : says}</button>;
}

export function WaitSaid({ waiting }: { waiting: boolean }) {
  return <div role="status" class="home-account-unseen">{waiting && "One moment…"}</div>;
}

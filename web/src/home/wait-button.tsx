import type { Ref } from "preact";

interface WaitButtonProps {
  says: string;
  waits?: string;
  kind?: "primary" | "ghost" | undefined;
  wide?: boolean;
  className?: string;
  submits?: boolean;
  waiting: boolean;
  blocked?: boolean;
  onPress?(): void;
  buttonRef?: Ref<HTMLButtonElement> | undefined;
}

const ONE_MOMENT = "One moment…";

export function WaitButton({ says, waits = ONE_MOMENT, kind, wide, className, submits, waiting, blocked, onPress, buttonRef }: WaitButtonProps) {
  return <button ref={buttonRef ?? null} type={submits ? "submit" : "button"} class={className ? "pony-button home-wait " + className : "pony-button home-wait"}
    data-kind={kind} data-wide={wide ? "" : undefined} disabled={blocked && !waiting}
    aria-disabled={waiting || undefined} data-reserve={waiting ? says : waits} onClick={(event) => {
      if (waiting) event.preventDefault();
      else onPress?.();
    }}><span>{waiting ? waits : says}</span></button>;
}

export function WaitSaid({ waiting, says = ONE_MOMENT }: { waiting: boolean; says?: string }) {
  return <div role="status" class="home-account-unseen">{waiting && says}</div>;
}

interface SaidProps {
  help?: string;
  longest: string;
  error: string;
  notice?: string;
  mark?: Ref<HTMLDivElement>;
}

export function Said({ help = "", longest, error, notice = "", mark }: SaidProps) {
  return <div class={error ? "home-account-said home-account-error" : "home-account-said"} id="home-account-said"
    {...(error ? { role: "alert" as const } : { "aria-live": notice ? "polite" as const : "off" as const })}
    data-help={help} data-longest={longest} {...(mark ? { ref: mark } : {})}><span>{error || notice || help}</span></div>;
}

import type { ComponentChildren, Ref } from "preact";

export function RuntimeCard({ name, detail, picture, onChoose, buttonRef }: {
  name: string;
  detail: string;
  picture?: ComponentChildren;
  onChoose(): void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return <button type="button" class="runtime-card" aria-label={name} ref={buttonRef ?? null} onClick={onChoose}>
    {picture}
    <strong>{name}</strong>
    <small>{detail}</small>
  </button>;
}

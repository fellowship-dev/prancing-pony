import type { Ref } from "preact";

export type AgentRuntime = "codex" | "claude-code" | "other";
export const runtimeNames = { codex: "Codex", "claude-code": "Claude Code", other: "Custom runtime" } as const;

const runtimes = [
  { id: "codex", name: runtimeNames.codex, publisher: "OpenAI" },
  { id: "claude-code", name: runtimeNames["claude-code"], publisher: "Anthropic" },
  { name: "Dots", publisher: "OpenAI" },
  { name: "Duet", publisher: "Anthropic" },
  { id: "other", name: runtimeNames.other, publisher: "Use your own app", image: "/app/custom-runtime.webp" },
] as const;

export function RuntimePicker({ available, excluded, onChoose, buttonRef }: {
  available: readonly AgentRuntime[];
  excluded?: AgentRuntime | undefined;
  onChoose(runtime: AgentRuntime): void;
  buttonRef?(runtime: AgentRuntime): Ref<HTMLButtonElement>;
}) {
  return <div class="runtime-cards" role="group" aria-label="Agent runtimes">
    {runtimes.map((card) => {
      const id = "id" in card ? card.id : undefined;
      if (id && id === excluded) return null;
      const enabled = id !== undefined && available.includes(id);
      const content = <>
        {"image" in card && <img class="runtime-custom" src={card.image} alt="" width="576" height="384" />}
        <strong>{card.name}</strong>
        <small>{enabled ? card.publisher : "Setup unavailable"}</small>
      </>;
      return enabled
        ? <button key={card.name} type="button" class="pony-card runtime-card" data-kind="flat"
            aria-label={card.name} ref={buttonRef?.(id) ?? null} onClick={() => onChoose(id)}>{content}</button>
        : <div key={card.name} class="pony-card runtime-card runtime-pending" data-kind="flat">{content}</div>;
    })}
  </div>;
}

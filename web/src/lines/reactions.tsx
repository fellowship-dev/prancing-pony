export type Reacted = Record<string, string[]>;

export function Reactions({ reacted, me, react }: { reacted: Reacted; me: string; react: (emoji: string, on: boolean) => void }) {
  const shown = Object.entries(reacted).filter(([, names]) => names.length);
  return (
    <div class="reacts">
      {shown.map(([emoji, names]) => {
        const mine = names.includes(me);
        return (
          <button key={emoji} class={"chip" + (mine ? " mine" : "")} type="button" title={names.map((name) => name.replace("@", "")).join(", ")} onClick={() => react(emoji, !mine)}>
            {emoji}
            <b>{String(names.length)}</b>
          </button>
        );
      })}
    </div>
  );
}

export function AddReaction({ at, open }: { at: { current: HTMLButtonElement | null }; open: (anchor: HTMLButtonElement) => void }) {
  return (
    <button class="addreact" type="button" aria-label="React to this line" ref={at} onClick={(event) => { event.stopPropagation(); if (at.current) open(at.current); }}>
      {"+"}
    </button>
  );
}

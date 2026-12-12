import { effect } from "@preact/signals";
import { render } from "preact";
import { tintOf } from "../api.ts";
import { colour } from "../identicon.ts";
import { hostOf } from "../inns.ts";
import { answer, badges, faces, type Badge, type Face } from "./kept.ts";

function InnBadge({ badge, face }: { badge: Badge; face: Face | undefined }) {
  const { one, on, news } = badge;
  const named = one.name || hostOf(one);
  const tint = tintOf(one.tint);
  const forget = (event: MouseEvent) => { event.preventDefault(); answer.forget(one); };
  return (
    <button
      type="button"
      class={"inn" + (on ? " on" : "")}
      title={named + " · " + hostOf(one)}
      style={tint === "hall" ? { background: colour(one.inn || one.base) } : undefined}
      data-tint={tint === "hall" ? undefined : tint}
      aria-label={named + (news ? ", unread lines" : "")}
      aria-current={on ? "true" : undefined}
      onClick={() => { if (!answer.isHere(one)) answer.open(one); }}
      onContextMenu={forget}
    >
      {face ? <img class="face" alt="" src={face.shown} /> : named.replace(/^the\s+/i, "").slice(0, 1)}
      {news ? <span class="news"></span> : null}
    </button>
  );
}

function Rail({ shown, drawnFaces }: { shown: Badge[]; drawnFaces: Record<string, Face> }) {
  return (
    <>
      {shown.map((badge) => <InnBadge key={badge.one.id} badge={badge} face={drawnFaces[badge.one.id]} />)}
      <button type="button" class="inn add" title="Add an inn" aria-label="Add an inn" onClick={() => answer.add()}>
        <svg viewBox="0 0 24 24"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
      </button>
    </>
  );
}

export function mountRail(at: HTMLElement) {
  at.replaceChildren();
  effect(() => {
    const shown = badges.value, drawnFaces = faces.value;
    if (shown) render(<Rail shown={shown} drawnFaces={drawnFaces} />, at);
  });
}

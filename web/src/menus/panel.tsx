import { effect, signal } from "@preact/signals";
import { render } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { identicon } from "../identicon.ts";

interface Me {
  nick: string;
  display: string;
  status: string;
}

const shownMe = signal<Me>({ nick: "", display: "", status: "" });

export const showMe = (nick: string, display: string, status: string) => { shownMe.value = { nick, display, status }; };

function Face({ nick }: { nick: string }) {
  const face = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => { if (face.current) face.current.replaceChildren(...(nick ? [identicon(nick)] : [])); }, [nick]);
  return <span class="face" ref={face}></span>;
}

export function mountPanel(face: HTMLElement, display: HTMLElement, at: HTMLElement, status: HTMLElement) {
  effect(() => {
    const me = shownMe.value;
    render(<Face nick={me.nick} />, face);
    render(me.display ? <>{me.display}</> : null, display);
    display.hidden = !me.display;
    render(me.nick && !me.nick.startsWith("@") ? <>{"@"}</> : null, at);
    render(me.status ? <>{me.status}</> : null, status);
    status.hidden = !me.status;
  });
}

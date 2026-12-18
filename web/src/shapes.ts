export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
}

export const SHAPES = {
  plus: ["M12 5v14M5 12h14"],
  plusStrokes: ["M12 5v14", "M5 12h14"],
  cross: ["M6 6l12 12", "M18 6 6 18"],
  hash: ["M5 9h14", "M5 15h14", "M10 4 8 20", "M16 4l-2 16"],
  lock: ["M7 11V8a5 5 0 0 1 10 0v3", "M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z"],
  person: ["M20 21a8 8 0 0 0-16 0", "M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z"],
  mic: [{ x: 9, y: 3, width: 6, height: 11, rx: 3 }, "M5 11a7 7 0 0 0 14 0M12 18v3"],
  stop: [{ x: 7, y: 7, width: 10, height: 10, rx: 2 }],
  send: ["M12 19V5M6 11l6-6 6 6"],
  check: ["M5 12l5 5 9-10"],
  page: ["M6 2h8l5 5v15H6z", "M14 2v5h5", "M9 13h7M9 17h5"],
  wide: ["M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"],
  more: [{ x: 4, y: 11, width: 2, height: 2, rx: 1 }, { x: 11, y: 11, width: 2, height: 2, rx: 1 }, { x: 18, y: 11, width: 2, height: 2, rx: 1 }],
  down: ["M12 4v12M6 11l6 6 6-6M5 20h14"],
  link: ["M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"],
  tab: ["M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"],
  trash: ["M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"],
  back: ["m15 18-6-6 6-6"],
} satisfies Record<string, (string | Rect)[]>;

export type Shape = keyof typeof SHAPES;

const DRAWN_IN = "http://www.w3.org/2000/svg";

export function glyphOf(shape: Shape): SVGSVGElement {
  const drawn = document.createElementNS(DRAWN_IN, "svg");
  drawn.setAttribute("viewBox", "0 0 24 24");
  drawn.setAttribute("aria-hidden", "true");
  for (const part of SHAPES[shape] as (string | Rect)[]) {
    const mark = document.createElementNS(DRAWN_IN, typeof part === "string" ? "path" : "rect");
    if (typeof part === "string") mark.setAttribute("d", part);
    else for (const [name, value] of Object.entries(part)) mark.setAttribute(name, String(value));
    drawn.append(mark);
  }
  return drawn;
}

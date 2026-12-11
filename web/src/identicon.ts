const SVG = "http://www.w3.org/2000/svg";
const WHITE = "rgba(255,255,255,.9)";

function hashOf(text: string): number {
  let h = 2166136261;
  for (const c of text) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export const colour = (nick: string) => "hsl(" + (hashOf(nick) % 360) + ", 45%, 40%)";

export function identicon(nick: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 7 7"); svg.setAttribute("class", "ident"); svg.setAttribute("aria-hidden", "true");
  const cell = (x: number, y: number) => {
    const r = document.createElementNS(SVG, "rect");
    r.setAttribute("x", String(x)); r.setAttribute("y", String(y)); r.setAttribute("width", "1.02"); r.setAttribute("height", "1.02"); r.setAttribute("fill", WHITE);
    svg.append(r);
  };
  const back = document.createElementNS(SVG, "rect");
  back.setAttribute("width", "7"); back.setAttribute("height", "7"); back.setAttribute("fill", colour(nick)); svg.append(back);
  let bits = hashOf("picture:" + nick);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) {
    if (bits & 1) { cell(1 + x, 1 + y); if (x < 2) cell(5 - x, 1 + y); }
    bits >>>= 1;
  }
  return svg;
}

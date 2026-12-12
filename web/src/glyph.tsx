const SHAPES = {
  plus: ["M12 5v14", "M5 12h14"],
  cross: ["M6 6l12 12", "M18 6 6 18"],
  hash: ["M5 9h14", "M5 15h14", "M10 4 8 20", "M16 4l-2 16"],
  lock: ["M7 11V8a5 5 0 0 1 10 0v3", "M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z"],
  person: ["M20 21a8 8 0 0 0-16 0", "M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z"],
  mic: ["M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z", "M5 11a7 7 0 0 0 14 0M12 18v3"],
  stop: ["M9 7h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z"],
  send: ["M12 19V5M6 11l6-6 6 6"],
};

export type Shape = keyof typeof SHAPES;

export function Glyph({ shape, class: named }: { shape: Shape; class?: string | undefined }) {
  return <svg class={named} viewBox="0 0 24 24">{SHAPES[shape].map((d) => <path key={d} d={d} />)}</svg>;
}

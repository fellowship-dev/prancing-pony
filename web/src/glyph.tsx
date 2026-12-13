import { SHAPES, type Rect, type Shape } from "./shapes.ts";

export function Glyph({ shape, class: named }: { shape: Shape; class?: string | undefined }) {
  return <svg class={named} viewBox="0 0 24 24">{(SHAPES[shape] as (string | Rect)[]).map((part, at) => (typeof part === "string" ? <path key={at} d={part} /> : <rect key={at} x={part.x} y={part.y} width={part.width} height={part.height} rx={part.rx} />))}</svg>;
}

"use client";

/**
 * Solution map: the 1,024-bit solution as a 32 × 32 grid, variable i at row
 * ⌊i/32⌋, column i mod 32. bit-1 / bit-0 tokens. Drawn as one SVG path per
 * value so 1,024 cells stay cheap.
 */
export function SolutionMap({ bits, size = 192, label }: { bits: string; size?: number; label: string }) {
  const side = Math.ceil(Math.sqrt(bits.length));
  const cell = 100 / side;
  let ones = "";
  for (let i = 0; i < bits.length; i++) {
    if (bits.charCodeAt(i) !== 49) continue;
    const r = Math.floor(i / side);
    const c = i % side;
    ones += `M${(c * cell + 0.08).toFixed(3)},${(r * cell + 0.08).toFixed(3)}h${(cell - 0.16).toFixed(3)}v${(cell - 0.16).toFixed(3)}h-${(cell - 0.16).toFixed(3)}z`;
  }
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} role="img" aria-label={label} className="block max-w-full rounded-[2px] border border-line" shapeRendering="crispEdges">
      <rect x={0} y={0} width={100} height={100} fill="var(--bit-0)" />
      <path d={ones} fill="var(--bit-1)" />
    </svg>
  );
}

/** Square placeholder tiles laid out exactly like PhotoGrid, so nothing shifts when pictures arrive. */
export function GridSkeleton({ cols = 4, gap = 2, rows = 6 }: { cols?: number; gap?: number; rows?: number }) {
  return (
    <div
      className="grid"
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap }}
      aria-hidden
    >
      {Array.from({ length: cols * rows }).map((_, i) => (
        <div
          key={i}
          className="aspect-square bg-paper-deep animate-shimmer"
          style={{ animationDelay: `${(i % cols) * 60}ms` }}
        />
      ))}
    </div>
  );
}

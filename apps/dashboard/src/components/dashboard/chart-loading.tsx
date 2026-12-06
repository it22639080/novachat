export function ChartLoading() {
  return (
    <div
      role="status"
      aria-label="Loading chart"
      className="flex h-full min-h-64 items-center justify-center rounded-xl bg-muted/40 text-xs text-muted-foreground"
    >
      Loading chart…
    </div>
  );
}

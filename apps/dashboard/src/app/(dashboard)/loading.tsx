import { Skeleton } from "@novachat/ui";
import { LoadingSkeleton } from "@/components/dashboard/loading-skeleton";

export default function Loading() {
  return (
    <div role="status" aria-label="Loading page" aria-busy="true" className="space-y-6">
      <span className="sr-only">Opening page…</span>
      <div className="space-y-3" aria-hidden="true">
        <Skeleton className="h-9 w-52" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <LoadingSkeleton />
    </div>
  );
}

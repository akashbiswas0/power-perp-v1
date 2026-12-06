import { Skeleton } from "@/components/ui/skeleton";

/** Layout-shaped placeholder shown while the trading UI and its accounts load. */
export function AppSkeleton() {
  return (
    <div className="min-h-dvh" aria-busy="true" aria-label="Loading the SOL² market">
      <div className="border-b border-border">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 md:px-6">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-9 w-36" />
        </div>
      </div>
      <div className="mx-auto max-w-7xl space-y-4 px-4 py-4 md:px-6">
        <Skeleton className="h-20 w-full" />
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-4">
            <Skeleton className="h-72 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
          <div className="space-y-4">
            <Skeleton className="h-96 w-full" />
            <Skeleton className="h-56 w-full" />
          </div>
        </div>
      </div>
    </div>
  );
}

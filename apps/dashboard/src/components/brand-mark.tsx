import { cn } from "@novachat/ui";

export function BrandMark({ className }: { className?: string }) {
  return (
    <span className={cn("nova-brand-mark", className)} aria-hidden="true">
      <svg viewBox="0 0 32 32" fill="none">
        <path
          d="M8 23V9l16 14V9"
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="24" cy="6" r="2" fill="currentColor" />
      </svg>
    </span>
  );
}

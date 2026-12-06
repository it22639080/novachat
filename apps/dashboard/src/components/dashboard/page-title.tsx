"use client";
import { usePathname } from "next/navigation";
import { navigationItems } from "./navigation";
import { cn } from "@novachat/ui";

export function PageTitle({
  children,
  className
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const pathname = usePathname();
  const Icon = navigationItems.find((item) => item.href === pathname)?.icon;
  return (
    <h1 className={cn("nova-page-title", className)}>
      {Icon ? (
        <span className="nova-page-title-icon" aria-hidden="true">
          <Icon size={23} strokeWidth={1.6} />
        </span>
      ) : null}
      <span>{children}</span>
    </h1>
  );
}

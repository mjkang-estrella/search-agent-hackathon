import Link from "next/link";
import type { ReactNode } from "react";
import { RelayLogo } from "@/components/relay-logo";
import { cn } from "@/lib/utils";

/** The header for pages outside the member area: the Relay logo on the left, optional controls on the right. */
export function SiteHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="mx-auto flex max-w-[1280px] items-center justify-between gap-3 px-5 pt-6 pb-2">
      <Link href="/" aria-label="Relay home" className="shrink-0 rounded-sm">
        <RelayLogo />
      </Link>
      {children ? <span className="flex min-w-0 items-center gap-2">{children}</span> : null}
    </header>
  );
}

export function Panel({ className, children, ...rest }: React.HTMLAttributes<HTMLElement>) {
  return (
    <section className={cn("rounded-2xl bg-card shadow-sm", className)} {...rest}>
      {children}
    </section>
  );
}

export function LoadingBlock({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
      <span className="size-2 animate-pulse rounded-full bg-[var(--airmail)]" />
      {label}
    </div>
  );
}

/** A page title with one optional line under it and an optional control on the right. */
export function PageTitle({ title, lead, action }: { title: string; lead?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 pt-4 pb-5">
      <div className="min-w-0">
        <h1 className="text-[26px] leading-tight font-extrabold tracking-[-0.02em]">{title}</h1>
        {lead ? <p className="mt-1 max-w-[62ch] text-[15px] text-muted-foreground">{lead}</p> : null}
      </div>
      {action}
    </div>
  );
}

/** A 15px bold muted label over a group of cards. */
export function SectionLabel({ children, count, className }: { children: ReactNode; count?: number; className?: string }) {
  return (
    <h2 className={cn("flex items-center gap-2 px-1 text-[15px] font-bold text-muted-foreground", className)}>
      {children}
      {count !== undefined ? <span className="text-[13px] font-semibold">{count}</span> : null}
    </h2>
  );
}

/** A quiet card for empty states. */
export function Quiet({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("rounded-2xl bg-card px-4 py-6 text-center text-[15px] text-muted-foreground shadow-sm", className)}>{children}</p>;
}

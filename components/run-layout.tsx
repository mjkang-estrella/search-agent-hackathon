"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MemberShell } from "@/components/member-shell";
import { LoadingBlock } from "@/components/shell";
import { RunContext } from "@/components/run-context";
import { cn } from "@/lib/utils";
import { dateTime } from "@/lib/format";

/** The frame for one search: its intention, when it ran, and the two views of it. */
export function RunLayout({ children }: { children: ReactNode }) {
  return (
    <MemberShell>
      <Run>{children}</Run>
    </MemberShell>
  );
}

function Run({ children }: { children: ReactNode }) {
  const { runId } = useParams<{ runId: Id<"runs"> }>();
  const pathname = usePathname();
  const view = useQuery(api.discovery.getDiscovery, { runId });
  // Back to the board with this memory and intention open, not the first one.
  const back = view?.intention ? `/?i=${view.intention._id}` : "/";
  const tabs = [
    { href: `/r/${runId}`, label: "How we found these" },
    { href: `/r/${runId}/evidence`, label: "Sources" },
  ];

  return (
    <>
      <div className="pt-2">
        <Link href={back} className="-ml-1 inline-flex min-h-10 items-center gap-1.5 px-1 text-[13px] font-semibold text-[var(--airmail)] hover:underline">
          <ArrowLeft aria-hidden className="size-3.5" /> Back to the board
        </Link>
        {view ? (
          <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-[26px] leading-tight font-extrabold tracking-[-0.02em]">{view.intention?.title ?? "Search"}</h1>
              <p className="text-[13px] text-muted-foreground">
                Searched {dateTime(view.run.startedAt)}
                {view.run.stale ? " · outdated, the intention changed" : ""}
              </p>
            </div>
            <nav aria-label="Run views" className="flex gap-1 rounded-full bg-card p-1 shadow-sm">
              {tabs.map((t) => (
                <Link
                  key={t.href}
                  href={t.href}
                  aria-current={pathname === t.href ? "page" : undefined}
                  className={cn(
                    "flex h-10 items-center rounded-full px-4 text-[13.5px] font-semibold transition",
                    pathname === t.href ? "bg-[var(--airmail)] text-white" : "text-muted-foreground hover:bg-[var(--chip)] hover:text-foreground",
                  )}
                >
                  {t.label}
                </Link>
              ))}
            </nav>
          </div>
        ) : null}
      </div>
      <div className="pt-6">
        {view === undefined ? (
          <LoadingBlock />
        ) : view === null ? (
          <p className="text-sm text-muted-foreground">This search isn&apos;t on your board. It may have been deleted.</p>
        ) : (
          <RunContext.Provider value={view}>{children}</RunContext.Provider>
        )}
      </div>
    </>
  );
}

"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { Account, useViewer } from "@/components/account";
import { RelayLogo } from "@/components/relay-logo";
import { cn } from "@/lib/utils";

export function PageSpinner() {
  return (
    <div role="status" aria-label="Loading" className="flex justify-center pt-24">
      <Loader2 className="size-6 animate-spin text-[var(--relay-purple-strong)]" />
    </div>
  );
}

const LeavingContext = createContext<(label: string | null) => void>(() => {});

/**
 * For an action that ends membership, such as deleting the account. While a label is set the shell shows it
 * in place of the page, so the member never lands on the invite screen halfway through.
 */
export function useLeaving() {
  return useContext(LeavingContext);
}

/**
 * The frame for every member page: the shared header and navigation, then the page.
 * Children mount only for a member, so their queries never run for anyone else. Everyone else goes to the home page,
 * which shows sign-in or the invite screen.
 */
export function MemberShell({ children, admin = false, narrow = false }: { children: ReactNode; admin?: boolean; narrow?: boolean }) {
  const { status, viewer } = useViewer();
  const router = useRouter();
  const [leaving, setLeaving] = useState<string | null>(null);
  const allowed = status === "member" && (!admin || viewer.admin);
  const denied = status !== "loading" && !allowed && leaving === null;
  useEffect(() => {
    if (denied) router.replace("/");
  }, [denied, router]);
  if (leaving !== null) {
    return (
      <p role="status" className="flex items-center justify-center gap-2 pt-24 text-[15px] font-semibold">
        <Loader2 aria-hidden className="size-5 animate-spin text-[var(--relay-purple-strong)]" /> {leaving}
      </p>
    );
  }
  if (!allowed) return <PageSpinner />;
  return (
    <LeavingContext.Provider value={setLeaving}>
      <div className="min-h-screen">
        <MemberHeader admin={viewer.admin} />
        <main className={cn("mx-auto px-5 pb-12", narrow ? "max-w-[760px]" : "max-w-[1280px]")}>{children}</main>
      </div>
    </LeavingContext.Provider>
  );
}

/** The Relay logo, the member navigation with its counts, and the account menu. On phones the navigation is its own scrolling row. */
export function MemberHeader({ admin }: { admin: boolean }) {
  const pathname = usePathname();
  const inbox = useQuery(api.matchmaker.inbox);
  const conversations = useQuery(api.chat.listConversations);
  const waiting = inbox?.waiting.length ?? 0;
  const unread = conversations?.reduce((n, c) => n + c.unread, 0) ?? 0;
  const items = [
    { href: "/", label: "Board", active: pathname === "/" || pathname.startsWith("/r/") },
    { href: "/inbox", label: "Inbox", count: waiting, countLabel: "waiting for your answer" },
    { href: "/chat", label: "Chat", count: unread, countLabel: "unread" },
    { href: "/connect", label: "Connect" },
    { href: "/settings", label: "Settings" },
    ...(admin ? [{ href: "/admin", label: "Admin" }] : []),
  ];
  return (
    <header className="mx-auto flex max-w-[1280px] flex-wrap items-center gap-x-3 gap-y-2 px-5 pt-5 pb-2">
      <Link href="/" aria-label="Relay home" className="order-1 shrink-0 rounded-sm">
        <RelayLogo />
      </Link>
      <nav
        aria-label="Main"
        className="no-scrollbar order-3 -mx-5 flex w-[calc(100%+2.5rem)] gap-1 overflow-x-auto px-5 py-1 md:order-2 md:mx-0 md:ml-4 md:w-auto md:flex-1 md:px-0"
      >
        {items.map((item) => {
          const active = item.active ?? pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[14px] font-semibold transition",
                active ? "bg-[var(--relay-purple)] text-[var(--ink)]" : "text-muted-foreground hover:bg-[var(--chip)] hover:text-foreground",
              )}
            >
              {item.label}
              {item.count ? (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--airmail)] px-1.5 text-[11px] font-bold text-white">
                  {item.count > 99 ? "99+" : item.count}
                  <span className="sr-only"> {item.countLabel}</span>
                </span>
              ) : null}
            </Link>
          );
        })}
      </nav>
      <span className="order-2 ml-auto md:order-3">
        <Account />
      </span>
    </header>
  );
}

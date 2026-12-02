"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import { Face } from "@/components/account";
import { MemberShell } from "@/components/member-shell";
import { LoadingBlock, PageTitle, Quiet } from "@/components/shell";
import { shortDate } from "@/lib/format";

export default function Page() {
  return (
    <MemberShell narrow>
      <Conversations />
    </MemberShell>
  );
}

function Conversations() {
  const conversations = useQuery(api.chat.listConversations);
  return (
    <>
      <PageTitle title="Chat" lead="A chat opens when you and another member both accept an introduction." />
      {conversations === undefined ? (
        <LoadingBlock />
      ) : conversations.length === 0 ? (
        <Quiet>
          No conversations yet. Proposals wait in your{" "}
          <Link href="/inbox" className="font-semibold text-[var(--relay-purple-strong)] underline">inbox</Link>.
        </Quiet>
      ) : (
        <ul className="grid gap-2">
          {conversations.map((c) => (
            <li key={c._id}>
              <Link href={`/chat/${c._id}`} className="flex items-center gap-3.5 rounded-2xl bg-card p-4 shadow-sm transition hover:shadow-md">
                <Face name={c.other.name} image={c.other.image} className="size-11" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-[16px] font-bold">{c.other.name}</span>
                    <span className="shrink-0 text-[12.5px] text-muted-foreground">{shortDate(c.at)}</span>
                  </span>
                  {c.about ? <span className="block truncate text-[12.5px] font-medium text-muted-foreground">About &ldquo;{c.about}&rdquo;</span> : null}
                  <span className={c.unread ? "mt-0.5 block truncate text-[14px] font-semibold" : "mt-0.5 block truncate text-[14px] text-[var(--ink-muted)]"}>
                    {c.closed ? "Closed" : c.lastMessage ? `${c.lastMessage.mine ? "You: " : ""}${c.lastMessage.text}` : "No messages yet. Say hello."}
                  </span>
                </span>
                {c.unread ? (
                  <span className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-[var(--airmail)] px-1.5 text-[12px] font-bold text-white">
                    {c.unread >= 50 ? "50+" : c.unread}
                    <span className="sr-only"> unread</span>
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

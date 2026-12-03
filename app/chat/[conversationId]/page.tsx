"use client";

import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Loader2, SendHorizontal, ShieldAlert } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Face } from "@/components/account";
import { ConfirmAction, useBusy } from "@/components/actions";
import { MemberShell, PageSpinner } from "@/components/member-shell";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { clockTime, shortDate } from "@/lib/format";
import { cn } from "@/lib/utils";

const MAX_CHARS = 4000;
const PAGE = 30;

type Conversation = NonNullable<FunctionReturnType<typeof api.chat.getConversation>>;

// The conversation id is read from the URL on the client, so the boundary lets the shell prerender.
export default function Page() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <MemberShell narrow>
        <ConversationView />
      </MemberShell>
    </Suspense>
  );
}

function ConversationView() {
  const { conversationId } = useParams<{ conversationId: Id<"conversations"> }>();
  const conversation = useQuery(api.chat.getConversation, { conversationId });
  // The address can hold any text. Messages are asked for only once the conversation is known to exist.
  const { results, status, loadMore } = usePaginatedQuery(api.chat.listMessages, conversation ? { conversationId } : "skip", { initialNumItems: PAGE });
  const markRead = useMutation(api.chat.markRead);
  const [safety, setSafety] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  // Distance from the bottom before older messages load, so the view stays on the message the member was reading.
  const anchor = useRef<number | null>(null);
  const messages = [...results].reverse();
  const newestId = results[0]?._id;
  const newestIncomingId = results.find((m) => !m.mine)?._id;

  // Opening the conversation reads it, and so does a message that arrives while it is open.
  const found = !!conversation;
  useEffect(() => {
    if (found) void markRead({ conversationId }).catch(() => {});
  }, [found, conversationId, newestIncomingId, markRead]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [newestId]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || anchor.current === null || status === "LoadingMore") return;
    el.scrollTop = el.scrollHeight - anchor.current;
    anchor.current = null;
  }, [results.length, status]);

  if (conversation === undefined) return <PageSpinner />;
  if (conversation === null) {
    return (
      <div className="pt-6">
        <h1 className="text-[22px] leading-tight font-extrabold tracking-[-0.015em]">This conversation is not available</h1>
        <p className="mt-2 text-[15px] text-muted-foreground">It may have been removed, or the link is wrong.</p>
        <Link href="/chat" className="mt-5 inline-flex h-10 items-center rounded-full bg-[var(--relay-purple)] px-4 text-[14px] font-bold text-[var(--ink)] hover:bg-[var(--relay-purple)]/80">
          All conversations
        </Link>
      </div>
    );
  }
  const { other } = conversation;

  return (
    <div className="flex h-[calc(100dvh-11rem)] min-h-[420px] flex-col pt-2 md:h-[calc(100dvh-8rem)]">
      <div className="flex items-center gap-3 pb-3">
        <Link href="/chat" aria-label="All conversations" className="flex size-10 shrink-0 items-center justify-center rounded-full hover:bg-[var(--chip)]">
          <ArrowLeft aria-hidden className="size-4" />
        </Link>
        <Face name={other.name} image={other.image} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[18px] leading-tight font-extrabold tracking-[-0.015em]">{other.name}</h1>
          {other.left ? <p className="text-[12.5px] text-muted-foreground">No longer on Relay</p> : null}
        </div>
        {conversation.closed ? null : (
          <Button variant="ghost" aria-expanded={safety} className="h-10 shrink-0 rounded-full px-3 text-[13px] font-semibold text-muted-foreground" onClick={() => setSafety(!safety)}>
            <ShieldAlert aria-hidden className="size-4" /> <span className="hidden sm:inline">Block or report</span>
            <span className="sr-only sm:hidden">Block or report</span>
          </Button>
        )}
      </div>

      {safety && !conversation.closed ? <Safety conversationId={conversationId} name={other.name} onDone={() => setSafety(false)} /> : null}

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto rounded-2xl bg-card p-4 shadow-sm">
        <Context conversation={conversation} />
        {status === "CanLoadMore" || status === "LoadingMore" ? (
          <div className="flex justify-center pb-3">
            <Button
              variant="outline"
              className="h-10 rounded-full px-4"
              disabled={status === "LoadingMore"}
              onClick={() => {
                const el = scroller.current;
                anchor.current = el ? el.scrollHeight - el.scrollTop : null;
                loadMore(PAGE);
              }}
            >
              {status === "LoadingMore" ? "Loading…" : "Load older messages"}
            </Button>
          </div>
        ) : null}
        {status === "LoadingFirstPage" ? <PageSpinner /> : null}
        <ol aria-label="Messages" className="grid gap-1.5">
          {messages.map((m, i) => {
            const previous = messages[i - 1];
            const newDay = !previous || new Date(previous.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
            return (
              <li key={m._id} className="grid">
                {newDay ? <span className="py-2 text-center text-[12px] font-semibold text-muted-foreground">{shortDate(m.createdAt)}</span> : null}
                <span
                  className={cn(
                    "max-w-[85%] rounded-2xl px-3.5 py-2 text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]",
                    m.mine ? "justify-self-end bg-[var(--relay-purple)] text-[var(--ink)]" : "justify-self-start bg-[var(--soft)]",
                  )}
                >
                  <span className="sr-only">{m.mine ? "You: " : `${other.name}: `}</span>
                  {m.text}
                  <span className="mt-0.5 block text-right text-[11px] text-[var(--ink-muted)]">{clockTime(m.createdAt)}</span>
                </span>
              </li>
            );
          })}
        </ol>
        {status === "Exhausted" && messages.length === 0 ? <p className="py-8 text-center text-[15px] text-muted-foreground">No messages yet. Say hello.</p> : null}
      </div>

      {conversation.closed ? (
        <p role="status" className="mt-3 rounded-2xl bg-[var(--soft)] px-4 py-3 text-center text-[14px] font-semibold text-[var(--ink-muted)]">
          {conversation.closedByYou ? "You closed this conversation. Relay won't match you two again." : "This conversation is closed."}
        </p>
      ) : (
        <Composer conversationId={conversationId} name={other.name} />
      )}
    </div>
  );
}

/** Why the two members were introduced. It sits above the first message. */
function Context({ conversation }: { conversation: Conversation }) {
  const c = conversation.context;
  if (!c) return null;
  return (
    <div className="mb-4 rounded-2xl bg-[var(--relay-peach-soft)] p-4 text-[14px] leading-relaxed">
      <p className="text-[13px] font-bold text-[var(--relay-purple-strong)]">Why Relay introduced you</p>
      <p className="mt-1 [overflow-wrap:anywhere]">{c.why}</p>
      <dl className="mt-2 grid gap-1 text-[13px]">
        <div className="flex flex-wrap gap-x-1.5">
          <dt className="font-bold text-[var(--ink-muted)]">Your intention</dt>
          <dd className="[overflow-wrap:anywhere]">{c.yourTitle}</dd>
        </div>
        <div className="flex flex-wrap gap-x-1.5">
          <dt className="font-bold text-[var(--ink-muted)]">{conversation.other.name}&apos;s intention</dt>
          <dd className="[overflow-wrap:anywhere]">{c.theirTitle}</dd>
        </div>
      </dl>
    </div>
  );
}

/** Enter sends and Shift+Enter starts a new line. Enter that confirms an input-method candidate does not send. */
function Composer({ conversationId, name }: { conversationId: Id<"conversations">; name: string }) {
  const send = useMutation(api.chat.sendMessage);
  const [text, setText] = useState("");
  const [busy, run] = useBusy();
  const box = useRef<HTMLTextAreaElement>(null);
  const body = text.trim();

  async function submit() {
    if (!body || busy) return;
    if (await run(() => send({ conversationId, text: body }))) setText("");
    box.current?.focus();
  }

  return (
    <form
      className="mt-3 flex items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="min-w-0 flex-1">
        <Textarea
          ref={box}
          rows={1}
          aria-label={`Message to ${name}`}
          placeholder={`Message ${name}`}
          value={text}
          maxLength={MAX_CHARS}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
          className="max-h-40 min-h-11 resize-none rounded-2xl bg-card px-3.5 py-2.5 text-[15px] md:text-[15px]"
        />
        {text.length > MAX_CHARS - 400 ? (
          <p role="status" className="mt-1 px-1 text-[12px] text-muted-foreground">
            {text.length.toLocaleString("en-US")} of {MAX_CHARS.toLocaleString("en-US")} characters
          </p>
        ) : null}
      </div>
      <Button type="submit" aria-label="Send" className="size-11 shrink-0 rounded-full bg-[var(--airmail)] text-white hover:bg-[var(--airmail)]/90" disabled={!body || busy}>
        {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <SendHorizontal aria-hidden className="size-4" />}
      </Button>
    </form>
  );
}

/** Block, or report and block. Each says what happens before the member confirms. */
function Safety({ conversationId, name, onDone }: { conversationId: Id<"conversations">; name: string; onDone: () => void }) {
  const block = useMutation(api.chat.blockMember);
  const report = useMutation(api.chat.reportMember);
  const [reason, setReason] = useState("");
  return (
    <div className="mb-3 grid gap-4 rounded-2xl bg-card p-4 shadow-sm">
      <div className="grid gap-2">
        <p className="text-[14px] leading-relaxed">
          <span className="font-bold">Block {name}. </span>
          <span className="text-[var(--ink-muted)]">The conversation closes and Relay won&apos;t match you two again.</span>
        </p>
        <ConfirmAction
          label="Block"
          prompt={`Block ${name}?`}
          confirmLabel="Block"
          done={`${name} is blocked`}
          danger
          className="justify-self-start"
          onConfirm={async () => {
            await block({ conversationId });
            onDone();
          }}
        />
      </div>
      <div className="grid gap-2 border-t border-[var(--line)] pt-4">
        <label htmlFor="report-reason" className="text-[14px] leading-relaxed">
          <span className="font-bold">Report {name}. </span>
          <span className="text-[var(--ink-muted)]">This also blocks them. A Relay admin will be able to read this conversation to review your report.</span>
        </label>
        <Textarea
          id="report-reason"
          rows={2}
          maxLength={2000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="What happened?"
          className="rounded-xl bg-[var(--ground)] text-[15px] md:text-[15px]"
        />
        <ConfirmAction
          label="Report and block"
          prompt="Send this report? An admin will read the conversation."
          confirmLabel="Send report"
          done="Report sent"
          danger
          disabled={reason.trim().length < 5}
          className="justify-self-start"
          onConfirm={async () => {
            await report({ conversationId, reason });
            onDone();
          }}
        />
      </div>
    </div>
  );
}

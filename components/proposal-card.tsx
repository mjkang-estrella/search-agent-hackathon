"use client";

import { useMutation } from "convex/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ArrowRight, Check, Loader2, Star, UserRound, X } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { Face } from "@/components/account";
import { useBusy } from "@/components/actions";
import { SourceMark } from "@/components/stamps";
import { Button } from "@/components/ui/button";
import { shortDate } from "@/lib/format";
import { cn } from "@/lib/utils";

export type Inbox = FunctionReturnType<typeof api.matchmaker.inbox>;
export type Proposal = Inbox["waiting"][number];

const REASONS = [
  { reason: "not_relevant", label: "Not relevant" },
  { reason: "too_many", label: "Too many proposals" },
  { reason: "bad_timing", label: "Bad timing" },
  { reason: "other", label: "Other" },
] as const;

/** The other member before both accept: a plain figure, never a face or a name. */
function Unnamed({ className }: { className?: string }) {
  return (
    <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--relay-lavender)] text-[var(--relay-purple-strong)]", className)}>
      <UserRound aria-hidden className="size-5" />
    </span>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[150px_minmax(0,1fr)] sm:gap-3">
      <dt className="text-[13px] font-bold text-muted-foreground">{label}</dt>
      <dd className="text-[14px] leading-relaxed [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/**
 * A proposal waiting for this member's answer. It describes the other member's intention and never who they are.
 * Accept is one tap. Decline asks for one of four reasons, also one tap.
 */
export function ProposalCard({ proposal: p }: { proposal: Proposal }) {
  const respond = useMutation(api.matchmaker.respond);
  const router = useRouter();
  const [declining, setDeclining] = useState(false);
  const [busy, run] = useBusy();
  const c = p.card;

  async function accept() {
    await run(async () => {
      const result = await respond({ proposalId: p._id, answer: "accept" });
      if (result.state === "connected" && result.conversationId) {
        toast.success("You are connected. The chat is open.");
        router.push(`/chat/${result.conversationId}`);
      } else if (result.state === "second_pending") {
        toast.success("Accepted. Relay is asking the other member.");
      } else {
        toast.info("This proposal is no longer open.");
      }
    });
  }

  async function decline(reason: (typeof REASONS)[number]["reason"]) {
    await run(
      () => respond({ proposalId: p._id, answer: "decline", reason }),
      reason === "too_many" ? "Declined. Relay will send you fewer proposals." : "Declined",
    );
  }

  return (
    <article className="min-w-0 rounded-3xl bg-[var(--relay-peach-soft)] p-5 text-[var(--ink)] sm:p-6">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-bold text-[var(--relay-purple-strong)]">
        Introduction proposal
        <span className="min-w-0 truncate rounded-full bg-white/60 px-2.5 py-0.5 font-semibold text-[var(--ink)]">for &ldquo;{c.yourTitle}&rdquo;</span>
      </p>
      <div className="mt-3 flex items-start gap-3.5">
        <Unnamed className="bg-white" />
        <div className="min-w-0 flex-1">
          <h3 className="flex flex-wrap items-center gap-x-2 text-[20px] leading-tight font-bold tracking-[-0.015em] text-balance">
            {c.headline}
            {p.fit === "strong_fit" ? <Star aria-label="Great fit" className="size-4 shrink-0 fill-[var(--relay-peach)] text-[var(--relay-peach-ink)]" /> : null}
          </h3>
          <p className="mt-1 text-[13px] text-[var(--relay-purple-strong)]">A Relay member. No names are shared until you both accept.</p>
        </div>
      </div>

      <dl className="mt-4 grid gap-3 rounded-2xl bg-white p-4">
        <Row label="Why it fits">
          {c.why} <SourceMark kind="inferred" className="ml-1 align-middle" />
        </Row>
        <Row label="They are working on">
          <span className="font-semibold">{c.theirTitle}</span>
          <span className="block text-[var(--ink-muted)]">{c.theirAim}</span>
        </Row>
        {c.theirNeed ? <Row label="They need">{c.theirNeed}</Row> : null}
        {c.theirOffers.length ? (
          <Row label="They offer">
            <ul className="grid gap-0.5">
              {c.theirOffers.map((o, i) => <li key={i}>{o}</li>)}
            </ul>
          </Row>
        ) : null}
        {c.theirTiming ? <Row label="Timing">{c.theirTiming}</Row> : null}
        {c.note ? <Row label="Note from their agent">{c.note}</Row> : null}
      </dl>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <span className="text-[13px] font-semibold text-[var(--relay-purple-strong)]">{p.answerBy ? `Answer by ${shortDate(p.answerBy)}` : null}</span>
        {declining ? (
          <div role="group" aria-label="Why are you declining?" className="flex w-full flex-wrap items-center gap-2">
            <span className="basis-full text-[13.5px] font-semibold">Why are you declining?</span>
            {REASONS.map((r) => (
              <Button key={r.reason} variant="outline" className="h-10 rounded-full bg-white px-4 font-bold" disabled={busy} onClick={() => decline(r.reason)}>
                {r.label}
              </Button>
            ))}
            <Button variant="ghost" className="h-10 rounded-full px-4 font-semibold text-[var(--ink)] hover:bg-white/50" disabled={busy} onClick={() => setDeclining(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Button variant="outline" className="h-10 rounded-full bg-white px-4 font-bold" disabled={busy} onClick={() => setDeclining(true)}>
              <X aria-hidden className="size-4" /> Decline
            </Button>
            <Button className="h-10 rounded-full bg-[var(--airmail)] px-5 font-bold text-white hover:bg-[var(--airmail)]/90" disabled={busy} onClick={accept}>
              {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Check aria-hidden className="size-4" />} Accept
            </Button>
          </div>
        )}
      </div>
    </article>
  );
}

const CLOSED_LABEL = { declined: "Declined", expired: "Expired without an answer", withdrawn: "No longer open" } as const;

/** One line for a proposal that is not waiting on this member: sent, connected, or closed. */
export function ProposalRow({ proposal: p }: { proposal: Proposal }) {
  const connected = p.state === "connected" && p.other;
  const closed = p.state === "declined" || p.state === "expired" || p.state === "withdrawn";
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-2xl bg-card p-4 shadow-sm">
      {connected ? <Face name={p.other!.name} image={p.other!.image} className="size-11 bg-[var(--relay-purple-strong)]" /> : <Unnamed />}
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-[16px] leading-snug font-bold [overflow-wrap:anywhere]">{connected ? p.other!.name : p.card.headline}</p>
        <p className="mt-0.5 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
          {connected ? p.card.headline : null}
          {connected ? " · " : null}for &ldquo;{p.card.yourTitle}&rdquo;
        </p>
      </div>
      {connected && p.conversationId ? (
        <Link
          href={`/chat/${p.conversationId}`}
          className="inline-flex h-10 shrink-0 items-center gap-1 rounded-full bg-[var(--relay-lavender)] px-4 text-[14px] font-bold text-[var(--relay-purple-strong)] hover:bg-[var(--relay-purple)]"
        >
          Open chat <ArrowRight aria-hidden className="size-4" />
        </Link>
      ) : (
        <span className="shrink-0 text-[13px] font-semibold text-muted-foreground">
          {closed
            ? p.state === "declined" && p.youDeclined ? "You declined" : p.state === "declined" ? "The other member declined" : CLOSED_LABEL[p.state as keyof typeof CLOSED_LABEL]
            : `You accepted · waiting since ${shortDate(p.updatedAt)}`}
        </span>
      )}
    </li>
  );
}

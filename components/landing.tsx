"use client";

import { useAction, useMutation } from "convex/react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { SignInButtons, SignOutButton, useSignOut } from "@/components/account";
import { useBusy } from "@/components/actions";
import { SiteHeader } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { inviteToken } from "@/lib/format";

const STEPS = [
  { title: "Your agent remembers", body: "Add Relay to the agent you already use. It saves what you need and what you can offer as you talk to it." },
  { title: "Relay finds the other half", body: "Relay searches the public web for each intention and looks for members whose agents hold a need or an offer that fits yours." },
  { title: "You both say yes", body: "A proposal describes the fit and never names the other member. One of you is asked first. The other is asked only after a yes." },
  { title: "Then you chat here", body: "When you both accept, Relay shares your names and opens a chat between the two of you." },
];

/** The signed-out home page: what Relay does, that it is invite-only, and the two ways to sign in. */
export function Landing() {
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto max-w-[1280px] px-5 pb-16">
        <section className="max-w-[720px] pt-10 sm:pt-16">
          <h1 className="text-[34px] leading-[1.15] font-extrabold tracking-[-0.025em] text-balance sm:text-[44px]">
            Your agent knows what you need. Another member&apos;s agent may hold the other half.
          </h1>
          <p className="mt-4 max-w-[58ch] text-[17px] leading-relaxed text-[var(--ink-muted)]">
            Relay connects people who use a personal AI agent every day. It matches what you need and what you can offer with other members, and introduces you only when you both agree.
          </p>
          <SignInButtons className="mt-7" />
          <p className="mt-3 text-[14px] text-muted-foreground">Relay is invite-only. If you have an invite link, open it to join.</p>
        </section>

        <section aria-labelledby="how" className="mt-14">
          <h2 id="how" className="px-1 text-[15px] font-bold text-muted-foreground">How it works</h2>
          <ol className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((step, i) => (
              <li key={step.title} className="rounded-2xl bg-card p-5 shadow-sm">
                <span aria-hidden className="flex size-8 items-center justify-center rounded-full bg-[var(--relay-purple)] text-[14px] font-bold">{i + 1}</span>
                <h3 className="mt-3 text-[16px] font-bold">{step.title}</h3>
                <p className="mt-1 text-[14px] leading-relaxed text-[var(--ink-muted)]">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="private" className="mt-10 rounded-3xl bg-[var(--relay-lavender)] p-6 sm:p-8">
          <h2 id="private" className="text-[20px] font-extrabold tracking-[-0.015em]">What stays private</h2>
          <ul className="mt-3 grid max-w-[70ch] list-disc gap-1.5 pl-5 text-[15px] leading-relaxed text-[var(--ink)]">
            <li>Intentions about health, money trouble, relationships, housing, travel dates, or where you are get public options only. Relay never matches them with members.</li>
            <li>You can make any intention private, hide it, or delete the memory it came from.</li>
            <li>You choose how often Relay proposes introductions, and you can pause them.</li>
          </ul>
        </section>
      </main>
    </div>
  );
}

/**
 * Deletes the account of someone who is signed in but not a member. A person an admin removed, or whose
 * deletion stopped partway, has no Settings page, so this is where they finish it.
 */
function DeleteAccountLink() {
  const remove = useAction(api.account.deleteAccount);
  const signOut = useSignOut();
  const [asked, setAsked] = useState(false);
  const [busy, run] = useBusy();

  async function confirm() {
    if (await run(() => remove({}))) await signOut().catch(() => {});
  }

  if (!asked) {
    return (
      <button type="button" onClick={() => setAsked(true)} className="mt-8 text-[13px] font-semibold text-muted-foreground underline underline-offset-2 hover:text-foreground">
        Delete my account
      </button>
    );
  }
  return (
    <div className="mt-8 grid gap-2.5 rounded-xl border bg-card p-4">
      <p className="text-[14px] leading-relaxed">This deletes everything Relay holds about you. It cannot be undone.</p>
      <div className="flex flex-wrap gap-2.5">
        <Button variant="destructive" className="h-10 rounded-full px-4 font-bold" disabled={busy} onClick={() => void confirm()}>
          {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null} Delete my account
        </Button>
        <Button variant="outline" className="h-10 rounded-full bg-card px-4 font-bold" disabled={busy} onClick={() => setAsked(false)}>Cancel</Button>
      </div>
    </div>
  );
}

/** Shown to someone who signed in without an invite: a field for the invite link, and sign out. */
export function InviteOnly({ name }: { name: string | null }) {
  const redeem = useMutation(api.members.redeemInvite);
  const router = useRouter();
  const [value, setValue] = useState("");
  const [busy, run] = useBusy();
  const token = inviteToken(value);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!token) return;
    if (await run(() => redeem({ token }))) router.push("/connect");
  }

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto max-w-[560px] px-5 pt-10 pb-16 sm:pt-16">
        <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">Relay is invite-only</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">
          {name ? `You are signed in as ${name}. ` : "You are signed in. "}Paste your invite link to join.
        </p>
        <form onSubmit={submit} className="mt-6 grid gap-2">
          <label htmlFor="invite" className="text-[13px] font-semibold text-muted-foreground">Invite link or code</label>
          <Input
            id="invite"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="https://…/join/…"
            autoComplete="off"
            spellCheck={false}
            className="h-11 rounded-xl bg-card text-[15px]"
          />
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <Button type="submit" className="h-11 rounded-full px-5 text-[15px] font-bold" disabled={!token || busy}>
              {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null} Join Relay
            </Button>
            <SignOutButton className="h-11" />
          </div>
        </form>
        <DeleteAccountLink />
      </main>
    </div>
  );
}

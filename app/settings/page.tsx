"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import { Face, SignOutButton } from "@/components/account";
import { useBusy } from "@/components/actions";
import { MemberShell, useLeaving } from "@/components/member-shell";
import { LoadingBlock, PageTitle, Panel } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText } from "@/lib/format";
import { cn } from "@/lib/utils";

const CONFIRM_WORD = "delete";

export default function Page() {
  return (
    <MemberShell narrow>
      <Settings />
    </MemberShell>
  );
}

function Settings() {
  const viewer = useQuery(api.members.viewer);
  return (
    <>
      <PageTitle title="Settings" />
      {!viewer ? (
        <LoadingBlock />
      ) : (
        <div className="grid gap-4">
          <Proactiveness current={viewer.proactiveness} />
          <Panel className="p-5">
            <h2 className="text-[17px] font-bold">Account</h2>
            <div className="mt-3 flex flex-wrap items-center gap-3.5">
              <Face name={viewer.name ?? viewer.email} image={viewer.image} className="size-12" />
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-[16px] font-bold">{viewer.name ?? "Member"}</p>
                {viewer.email ? <p className="truncate text-[14px] text-muted-foreground">{viewer.email}</p> : null}
              </div>
              <SignOutButton />
            </div>
          </Panel>
          <DeleteAccount />
        </div>
      )}
    </>
  );
}

type Level = { level: number; name: string; description: string };

/** How often Relay proposes introductions. The level also moves on its own from the member's answers. */
function Proactiveness({ current }: { current: Level }) {
  const levels = useQuery(api.members.proactivenessLevels);
  const adjust = useMutation(api.members.adjustProactiveness);
  const [busy, run] = useBusy();
  const paused = current.level === 0;
  const top = levels ? Math.max(...levels.map((l) => l.level)) : Number.POSITIVE_INFINITY;
  return (
    <Panel className="p-5">
      <h2 className="text-[17px] font-bold">Proposals</h2>
      <p className="mt-1 text-[14px] leading-relaxed text-muted-foreground">
        How often Relay proposes introductions. It moves up when you accept and down when you decline, and you can change it here.
      </p>
      <p role="status" className="mt-4 rounded-2xl bg-[var(--relay-lavender)] px-4 py-3">
        <span className="block text-[13px] font-bold text-[var(--relay-purple-strong)]">Now</span>
        <span className="block text-[20px] font-extrabold tracking-[-0.015em]">{current.name}</span>
        <span className="block text-[14px] text-[var(--ink-muted)]">{current.description}</span>
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {paused ? (
          <Button className="h-10 rounded-full px-4 font-bold" disabled={busy} onClick={() => run(() => adjust({ change: "resume" }), "Proposals resumed")}>
            Resume
          </Button>
        ) : (
          <>
            <Button variant="outline" className="h-10 rounded-full bg-card px-4 font-bold" disabled={busy || current.level >= top} onClick={() => run(() => adjust({ change: "more" }))}>
              More
            </Button>
            <Button variant="outline" className="h-10 rounded-full bg-card px-4 font-bold" disabled={busy || current.level <= 1} onClick={() => run(() => adjust({ change: "fewer" }))}>
              Fewer
            </Button>
            <Button variant="outline" className="h-10 rounded-full bg-card px-4 font-bold" disabled={busy} onClick={() => run(() => adjust({ change: "pause" }), "Proposals paused")}>
              Pause
            </Button>
          </>
        )}
      </div>
      {levels ? (
        <ol aria-label="Levels" className="mt-4 grid gap-1 border-t border-[var(--line)] pt-3">
          {levels.map((l) => (
            <li
              key={l.level}
              aria-current={l.level === current.level ? "true" : undefined}
              className={cn("grid gap-x-3 rounded-xl px-3 py-2 text-[14px] sm:grid-cols-[110px_minmax(0,1fr)]", l.level === current.level ? "bg-[var(--soft)]" : "text-muted-foreground")}
            >
              <span className={cn("font-bold", l.level === current.level && "text-foreground")}>{l.name}</span>
              <span>{l.description}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </Panel>
  );
}

/** Deleting the account removes everything, so the member types a word before the button works. */
function DeleteAccount() {
  const remove = useAction(api.account.deleteAccount);
  const { signOut } = useAuthActions();
  const setLeaving = useLeaving();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const ready = typed.trim().toLowerCase() === CONFIRM_WORD;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    // Membership ends as soon as deletion starts, so the shell shows this line until the browser is signed out.
    setLeaving("Deleting your account");
    try {
      await remove({});
    } catch (e) {
      toast.error(errorText(e));
      setLeaving(null);
      return;
    }
    // The account is gone, so the session is already revoked. Signing out clears what the browser still holds.
    await signOut().catch(() => {});
    router.replace("/");
  }

  return (
    <Panel className="p-5">
      <h2 className="text-[17px] font-bold">Delete my account</h2>
      <p className="mt-1 text-[14px] leading-relaxed text-muted-foreground">This deletes everything Relay holds about you and cannot be undone:</p>
      <ul className="mt-2 grid list-disc gap-0.5 pl-5 text-[14px] leading-relaxed text-[var(--ink-muted)]">
        <li>Your memories, including their text in Supermemory</li>
        <li>Your intentions and everything Relay found for them</li>
        <li>Your proposals, open and past</li>
        <li>Your chats, for you and for the members you talked with</li>
        <li>Your agent key and wake address</li>
      </ul>
      {open ? (
        <form onSubmit={submit} className="mt-4 grid gap-2">
          <label htmlFor="confirm-delete" className="text-[13px] font-semibold text-muted-foreground">Type &ldquo;{CONFIRM_WORD}&rdquo; to confirm</label>
          <Input id="confirm-delete" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} className="h-11 max-w-[260px] rounded-xl bg-card text-[15px]" />
          <div className="mt-1 flex flex-wrap items-center gap-2.5">
            <Button type="submit" variant="destructive" className="h-10 rounded-full px-4 font-bold" disabled={!ready}>
              Delete my account
            </Button>
            <Button type="button" variant="ghost" className="h-10 rounded-full px-4 font-semibold text-muted-foreground" onClick={() => { setOpen(false); setTyped(""); }}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button variant="destructive" className="mt-4 h-10 rounded-full px-4 font-bold" onClick={() => setOpen(true)}>
          Delete my account
        </Button>
      )}
    </Panel>
  );
}

"use client";

import { useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { SignInButtons, SignOutButton, useViewer } from "@/components/account";
import { PageSpinner } from "@/components/member-shell";
import { SiteHeader } from "@/components/shell";
import { errorText } from "@/lib/format";

// The token is read from the URL on the client, so the boundary lets the shell prerender.
export default function Page() {
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto max-w-[560px] px-5 pt-10 pb-16 sm:pt-16">
        <Suspense fallback={<PageSpinner />}>
          <Join />
        </Suspense>
      </main>
    </div>
  );
}

/**
 * An invite link. Signed out, it says whether the link works and offers sign-in, which returns to this same address.
 * Signed in, it redeems the invite once and moves on to connecting an agent.
 */
function Join() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const { status, viewer } = useViewer();
  const problem = useQuery(api.members.checkInvite, { token });
  const redeem = useMutation(api.members.redeemInvite);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (status === "member" && !started.current) router.replace("/");
  }, [status, router]);

  useEffect(() => {
    if (status !== "notMember" || started.current) return;
    started.current = true;
    redeem({ token }).then(() => router.replace("/connect"), (e) => setError(errorText(e)));
  }, [status, token, redeem, router]);

  if (status === "loading" || status === "member" || (status === "notMember" && !error)) {
    return (
      <p role="status" className="flex items-center gap-2 pt-6 text-[15px] font-semibold">
        <Loader2 aria-hidden className="size-4 animate-spin text-[var(--relay-purple-strong)]" />
        {status === "notMember" ? "Joining Relay" : "Loading"}
      </p>
    );
  }

  if (status === "notMember") {
    return (
      <>
        <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">This invite didn&apos;t work</h1>
        <p role="alert" className="mt-3 text-[15px] font-semibold text-[var(--danger)]">{error}</p>
        <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">
          {viewer.name ?? viewer.email ? `You are signed in as ${viewer.name ?? viewer.email}. ` : null}Ask the person who invited you for a new link.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-2.5">
          <Link href="/" className="inline-flex h-11 items-center rounded-full bg-[var(--relay-purple)] px-5 text-[15px] font-bold text-[var(--ink)] hover:bg-[var(--relay-purple)]/80">
            Paste another link
          </Link>
          <SignOutButton className="h-11" />
        </div>
      </>
    );
  }

  if (problem === undefined) return <PageSpinner />;
  if (problem) {
    return (
      <>
        <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">{problem}</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">Ask the person who invited you for a new link. Relay is invite-only.</p>
        <Link href="/" className="mt-6 inline-flex h-11 items-center rounded-full bg-[var(--relay-purple)] px-5 text-[15px] font-bold text-[var(--ink)] hover:bg-[var(--relay-purple)]/80">
          About Relay
        </Link>
      </>
    );
  }
  return (
    <>
      <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">You&apos;re invited to Relay</h1>
      <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">
        Relay matches what your agent knows you need and can offer with other members. No name is shared until you both accept an introduction.
      </p>
      <SignInButtons className="mt-6" />
      <p className="mt-3 text-[14px] text-muted-foreground">Sign in to join. Next you connect your agent.</p>
    </>
  );
}

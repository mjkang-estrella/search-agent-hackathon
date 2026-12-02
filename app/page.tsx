"use client";

import { Suspense } from "react";
import { useViewer } from "@/components/account";
import { Board } from "@/components/board";
import { InviteOnly, Landing } from "@/components/landing";
import { MemberHeader, PageSpinner } from "@/components/member-shell";

/** The home page: the landing page when signed out, the invite screen for a non-member, and the board for a member. */
export default function Page() {
  const { status, viewer } = useViewer();
  if (status === "loading") return <PageSpinner />;
  if (status === "signedOut") return <Landing />;
  if (status === "notMember") return <InviteOnly name={viewer.name ?? viewer.email} />;
  return (
    <div className="min-h-screen">
      <MemberHeader admin={viewer.admin} />
      <main className="mx-auto max-w-[1280px] px-5 pb-12">
        {/* The board reads the selected memory from the URL, so the boundary lets the shell prerender. */}
        <Suspense fallback={<PageSpinner />}>
          <Board />
        </Suspense>
      </main>
    </div>
  );
}

"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import { MemberShell } from "@/components/member-shell";
import { ProposalCard, ProposalRow, type Proposal } from "@/components/proposal-card";
import { LoadingBlock, PageTitle, Quiet, SectionLabel } from "@/components/shell";

export default function Page() {
  return (
    <MemberShell narrow>
      <Inbox />
    </MemberShell>
  );
}

function Inbox() {
  const inbox = useQuery(api.matchmaker.inbox);
  const viewer = useQuery(api.members.viewer);
  return (
    <>
      <PageTitle title="Inbox" lead="Relay proposes an introduction when your intention and another member's fit. Names are shared only after you both accept." />
      {inbox === undefined ? (
        <LoadingBlock />
      ) : (
        <div className="grid gap-8">
          <section aria-labelledby="waiting" className="grid gap-3">
            <SectionLabel count={inbox.waiting.length}><span id="waiting">Waiting for your answer</span></SectionLabel>
            {inbox.waiting.map((p) => <ProposalCard key={p._id} proposal={p} />)}
            {inbox.waiting.length === 0 ? (
              <Quiet>
                {viewer?.proactiveness.level === 0 ? (
                  <>Proposals are paused. <Link href="/settings" className="font-semibold text-[var(--relay-purple-strong)] underline">Resume in settings</Link></>
                ) : (
                  "Nothing is waiting for you. New proposals show up here."
                )}
              </Quiet>
            ) : null}
          </section>
          <Group id="sent" title="Waiting on the other member" proposals={inbox.sent} />
          <Group id="connected" title="Connected" proposals={inbox.connected} />
          <Group id="closed" title="Recently closed" proposals={inbox.closed} />
        </div>
      )}
    </>
  );
}

function Group({ id, title, proposals }: { id: string; title: string; proposals: Proposal[] }) {
  if (proposals.length === 0) return null;
  return (
    <section aria-labelledby={id} className="grid gap-2">
      <SectionLabel count={proposals.length}><span id={id}>{title}</span></SectionLabel>
      <ul className="grid gap-2">
        {proposals.map((p) => <ProposalRow key={p._id} proposal={p} />)}
      </ul>
    </section>
  );
}

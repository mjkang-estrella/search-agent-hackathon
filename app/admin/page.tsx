"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { ConfirmAction, CopyField, useBusy } from "@/components/actions";
import { MemberShell } from "@/components/member-shell";
import { LoadingBlock, PageTitle, Panel, Quiet, SectionLabel } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dateTime, shortDate } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function Page() {
  return (
    <MemberShell admin narrow>
      <PageTitle title="Admin" lead="Invite people, remove members, and review reports. Relay decides matches on its own." />
      <div className="grid gap-8">
        <Reports />
        <Invites />
        <Members />
      </div>
    </MemberShell>
  );
}

function Tag({ tone = "muted", children }: { tone?: "muted" | "danger" | "live"; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center rounded-full px-2 text-[11px] font-bold whitespace-nowrap",
        tone === "danger" ? "bg-[var(--danger)]/10 text-[var(--danger)]" : tone === "live" ? "bg-[var(--relay-lavender)] text-[var(--relay-purple-strong)]" : "bg-[var(--chip)] text-[var(--ink-muted)]",
      )}
    >
      {children}
    </span>
  );
}

// ---------- Invites ----------

function Invites() {
  const invites = useQuery(api.members.listInvites);
  const create = useMutation(api.members.createInvite);
  const revoke = useMutation(api.members.revokeInvite);
  const [label, setLabel] = useState("");
  const [maxUses, setMaxUses] = useState("1");
  const [days, setDays] = useState("14");
  const [link, setLink] = useState<string | null>(null);
  const [busy, run] = useBusy();
  // Read once, when the section opens. That is close enough for a status tag.
  const [loadedAt] = useState(() => Date.now());
  const uses = Number(maxUses);
  const expiry = days.trim() === "" ? null : Number(days);
  const valid = Number.isInteger(uses) && uses >= 1 && uses <= 1000 && (expiry === null || (Number.isFinite(expiry) && expiry > 0));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return;
    if (await run(async () => setLink(await create({ label, maxUses: uses, expiresInDays: expiry })))) setLabel("");
  }

  return (
    <section aria-labelledby="invites" className="grid gap-3">
      <SectionLabel><span id="invites">Invites</span></SectionLabel>
      <Panel className="p-5">
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_110px_130px_auto] sm:items-end">
          <div className="grid gap-1.5">
            <label htmlFor="invite-label" className="text-[13px] font-semibold text-muted-foreground">Label</label>
            <Input id="invite-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="Who is it for?" className="h-11 rounded-xl bg-card text-[15px]" />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="invite-uses" className="text-[13px] font-semibold text-muted-foreground">Uses</label>
            <Input id="invite-uses" type="number" inputMode="numeric" min={1} max={1000} step={1} required value={maxUses} onChange={(e) => setMaxUses(e.target.value)} className="h-11 rounded-xl bg-card text-[15px]" />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="invite-days" className="text-[13px] font-semibold text-muted-foreground">Expires in days</label>
            <Input id="invite-days" type="number" inputMode="numeric" min={1} step={1} value={days} onChange={(e) => setDays(e.target.value)} placeholder="Never" className="h-11 rounded-xl bg-card text-[15px]" />
          </div>
          <Button type="submit" className="h-11 rounded-full px-5 font-bold" disabled={busy || !valid}>
            {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null} Create link
          </Button>
        </form>
        <p className="mt-2 text-[13px] text-muted-foreground">Leave the days empty for a link that never expires.</p>
        {link ? (
          <div className="mt-4 rounded-2xl bg-[var(--relay-peach-soft)] p-4">
            <CopyField label="Invite link" value={link} />
            <p role="alert" className="mt-2 flex items-start gap-1.5 text-[13.5px] font-semibold text-[var(--relay-peach-ink)]">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /> Copy it now. Relay will not show this link again.
            </p>
          </div>
        ) : null}
      </Panel>
      {invites === undefined ? (
        <LoadingBlock />
      ) : invites.length === 0 ? (
        <Quiet>No invites yet.</Quiet>
      ) : (
        <ul className="grid gap-2">
          {invites.map((i) => {
            const expired = i.expiresAt !== null && i.expiresAt < loadedAt;
            const usedUp = i.uses >= i.maxUses;
            const open = i.revokedAt === null && !expired && !usedUp;
            return (
              <li key={i._id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-card p-4 shadow-sm">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="flex flex-wrap items-center gap-2 text-[15px] font-bold [overflow-wrap:anywhere]">
                    {i.label}
                    {i.revokedAt !== null ? <Tag tone="danger">Turned off</Tag> : expired ? <Tag>Expired</Tag> : usedUp ? <Tag>Used up</Tag> : <Tag tone="live">Open</Tag>}
                  </p>
                  <p className="mt-0.5 text-[13px] text-muted-foreground">
                    Used {i.uses} of {i.maxUses} · created {shortDate(i.createdAt)} · {i.expiresAt === null ? "never expires" : `${expired ? "expired" : "expires"} ${shortDate(i.expiresAt)}`}
                  </p>
                </div>
                {open ? (
                  <ConfirmAction label="Turn off" prompt="Turn off this invite link?" confirmLabel="Turn off" done="Invite turned off" danger onConfirm={() => revoke({ inviteId: i._id })} />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ---------- Members ----------

function Members() {
  const members = useQuery(api.members.listMembers);
  const remove = useMutation(api.members.removeMember);
  const viewer = useQuery(api.members.viewer);
  return (
    <section aria-labelledby="members" className="grid gap-3">
      <SectionLabel count={members?.filter((m) => !m.removed).length}><span id="members">Members</span></SectionLabel>
      {members === undefined ? (
        <LoadingBlock />
      ) : (
        <ul className="grid gap-2">
          {members.map((m) => (
            <li key={m._id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-card p-4 shadow-sm">
              <div className="min-w-0 flex-1 basis-56">
                <p className="flex flex-wrap items-center gap-2 text-[15px] font-bold [overflow-wrap:anywhere]">
                  {m.name ?? "Member"}
                  {m.role === "admin" ? <Tag tone="live">Admin</Tag> : null}
                  {m.removed ? <Tag tone="danger">Removed</Tag> : null}
                </p>
                <p className="mt-0.5 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
                  {m.email ?? "No email"} · joined {shortDate(m.joinedAt)}
                </p>
              </div>
              {!m.removed && m._id !== viewer?._id ? (
                <ConfirmAction
                  label="Remove"
                  prompt={`Remove ${m.name ?? "this member"}? Their intentions leave matching and their open proposals close.`}
                  confirmLabel="Remove member"
                  done="Member removed"
                  danger
                  onConfirm={() => remove({ userId: m._id })}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------- Reports ----------

function Reports() {
  const reports = useQuery(api.chat.listReports);
  const resolve = useMutation(api.chat.resolveReport);
  const remove = useMutation(api.members.removeMember);
  return (
    <section aria-labelledby="reports" className="grid gap-3">
      <SectionLabel count={reports?.length}><span id="reports">Open reports</span></SectionLabel>
      {reports === undefined ? (
        <LoadingBlock />
      ) : reports.length === 0 ? (
        <Quiet>No open reports.</Quiet>
      ) : (
        <ul className="grid gap-3">
          {reports.map((r) => (
            <li key={r._id}>
              <Panel className="p-5">
                <p className="text-[13px] text-muted-foreground">
                  {dateTime(r.createdAt)} · {r.reporter.name}{r.reporter.email ? ` (${r.reporter.email})` : ""} reported
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[17px] font-bold [overflow-wrap:anywhere]">
                  {r.reported.name}
                  {r.reported.email ? <span className="text-[14px] font-medium text-muted-foreground">{r.reported.email}</span> : null}
                  {r.reported.removed ? <Tag tone="danger">Removed</Tag> : null}
                </p>
                <p className="mt-3 rounded-xl bg-[var(--relay-peach-soft)] px-3.5 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{r.reason}</p>
                <details className="group mt-3">
                  <summary className="flex min-h-10 cursor-pointer list-none items-center text-[13px] font-semibold text-[var(--relay-purple-strong)] hover:underline [&::-webkit-details-marker]:hidden">
                    Conversation, last {r.messages.length} {r.messages.length === 1 ? "message" : "messages"}
                  </summary>
                  {r.messages.length === 0 ? (
                    <p className="text-[13px] text-muted-foreground">No messages were sent.</p>
                  ) : (
                    <ol className="mt-1 grid max-h-[360px] gap-1.5 overflow-y-auto rounded-xl bg-[var(--soft)] p-3">
                      {r.messages.map((m, i) => (
                        <li key={i} className="text-[13.5px] leading-relaxed [overflow-wrap:anywhere]">
                          <span className="font-bold">{m.fromReported ? r.reported.name : r.reporter.name}</span>{" "}
                          <span className="text-[12px] text-muted-foreground">{dateTime(m.createdAt)}</span>
                          <span className="block whitespace-pre-wrap">{m.text}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </details>
                <div className="mt-3 flex flex-wrap items-center gap-2.5 border-t border-[var(--line)] pt-3">
                  <ConfirmAction label="Resolve" prompt="Close this report?" confirmLabel="Resolve" done="Report resolved" onConfirm={() => resolve({ reportId: r._id })} />
                  {r.reported.removed ? null : (
                    <ConfirmAction
                      label="Remove member"
                      prompt={`Remove ${r.reported.name} from Relay?`}
                      confirmLabel="Remove member"
                      done="Member removed"
                      danger
                      onConfirm={() => remove({ userId: r.reported._id })}
                    />
                  )}
                </div>
              </Panel>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

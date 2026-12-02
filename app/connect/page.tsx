"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Check, CircleAlert, Loader2, TriangleAlert } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { ConfirmAction, CopyField, useBusy } from "@/components/actions";
import { MemberShell } from "@/components/member-shell";
import { LoadingBlock, PageTitle, Panel } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dateTime } from "@/lib/format";

type Connection = FunctionReturnType<typeof api.agentAccess.getConnection>;

export default function Page() {
  return (
    <MemberShell narrow>
      <Connect />
    </MemberShell>
  );
}

function Connect() {
  const connection = useQuery(api.agentAccess.getConnection);
  // The key is returned once, when it is created. It lives only in this page's memory until the member leaves.
  const [newKey, setNewKey] = useState<string | null>(null);
  return (
    <>
      <PageTitle
        title="Connect your agent"
        lead="Give the agent you already use a key, the Relay connector, and the Relay skill. After that it saves memories and brings you proposals on its own."
      />
      {connection === undefined ? (
        <LoadingBlock />
      ) : (
        <ol className="grid gap-4">
          <Step n={1} title="Create your agent key">
            <KeySection connection={connection} newKey={newKey} onKey={setNewKey} />
          </Step>
          <Step n={2} title="Add the Relay connector">
            <p className="text-[14px] leading-relaxed text-[var(--ink-muted)]">
              In Grok Bot, add Relay as a new MCP server (some agents call this a connector). Paste this address, choose a Bearer token for authorization, and paste your key as the token.
            </p>
            <CopyField label="Connector address" value={connection.connectorUrl} className="mt-3" />
            <CopyField
              label="Fallback: address with the key inside"
              value={`${connection.connectorUrl}?key=${newKey ?? "YOUR_KEY"}`}
              hint="Use this only if your agent accepts an address and nothing else. Anyone who has this address can act as your agent, so keep it private."
              className="mt-4"
            />
          </Step>
          <Step n={3} title="Install the Relay skill">
            <p className="text-[14px] leading-relaxed text-[var(--ink-muted)]">
              Ask Grok Bot to install the skill at this address. The skill tells your agent when to save a memory, when to check for proposals, and how to ask you about them.
            </p>
            <CopyField label="Skill address" value={connection.skillUrl} className="mt-3" />
          </Step>
          <Step n={4} title="Let Relay wake your agent" optional>
            <WebhookSection webhook={connection.webhook} />
          </Step>
          <li className="px-1 text-[14px] leading-relaxed text-muted-foreground">
            Grok Bot is the example here. The same steps work for any agent that supports MCP. To check the connection, tell your agent something you need or can offer and ask it to save that to Relay. The memory shows up on your board.
          </li>
        </ol>
      )}
    </>
  );
}

function Step({ n, title, optional = false, children }: { n: number; title: string; optional?: boolean; children: React.ReactNode }) {
  return (
    <li>
      <Panel className="p-5">
        <h2 className="flex items-center gap-2.5 text-[17px] font-bold">
          <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--relay-purple)] text-[13px]">{n}</span>
          {title}
          {optional ? <span className="text-[13px] font-medium text-muted-foreground">Optional</span> : null}
        </h2>
        <div className="mt-3">{children}</div>
      </Panel>
    </li>
  );
}

function KeySection({ connection, newKey, onKey }: { connection: Connection; newKey: string | null; onKey: (key: string | null) => void }) {
  const issue = useMutation(api.agentAccess.issueKey);
  const revoke = useMutation(api.agentAccess.revokeKey);
  const [busy, run] = useBusy();
  const key = connection.key;
  const create = () => run(async () => onKey(await issue({})));

  if (!key) {
    return (
      <>
        <p className="text-[14px] leading-relaxed text-[var(--ink-muted)]">The key lets your agent act for you on Relay. You have one key at a time.</p>
        <Button className="mt-3 h-11 rounded-full px-5 text-[15px] font-bold" disabled={busy} onClick={create}>
          {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null} Create key
        </Button>
      </>
    );
  }
  return (
    <>
      {newKey ? (
        <div className="rounded-2xl bg-[var(--relay-peach-soft)] p-4">
          <CopyField label="Your agent key" value={newKey} />
          <p role="alert" className="mt-2 flex items-start gap-1.5 text-[13.5px] font-semibold text-[var(--relay-peach-ink)]">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /> Copy it now. Relay will not show this key again.
          </p>
        </div>
      ) : null}
      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[14px] first:mt-0">
        <dt className="text-muted-foreground">Key</dt>
        <dd className="font-semibold">Ends in {key.hint}</dd>
        <dt className="text-muted-foreground">Created</dt>
        <dd>{dateTime(key.createdAt)}</dd>
        <dt className="text-muted-foreground">Last used</dt>
        <dd>{key.lastUsedAt ? `${dateTime(key.lastUsedAt)}${key.lastAgent ? ` by ${key.lastAgent}` : ""}` : "Not used yet"}</dd>
      </dl>
      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <ConfirmAction
          label="Replace key"
          prompt="Replace the key? The old one stops working at once."
          confirmLabel="Replace"
          onConfirm={async () => onKey(await issue({}))}
        />
        <ConfirmAction
          label="Revoke key"
          prompt="Revoke the key? Your agent loses access to Relay."
          confirmLabel="Revoke"
          done="Key revoked"
          danger
          onConfirm={async () => {
            await revoke({});
            onKey(null);
          }}
        />
      </div>
    </>
  );
}

function WebhookSection({ webhook }: { webhook: Connection["webhook"] }) {
  const save = useMutation(api.agentAccess.setWebhook);
  const clear = useMutation(api.agentAccess.clearWebhook);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, run] = useBusy();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (await run(() => save({ url: url.trim(), secret: secret.trim() || null }), "Wake address saved")) {
      setUrl("");
      setSecret("");
      setEditing(false);
    }
  }

  return (
    <>
      <p className="text-[14px] leading-relaxed text-[var(--ink-muted)]">
        When a proposal or message arrives, Relay can call an address that wakes your agent, so you hear about it without asking. Your agent can set this itself by calling the <code className="rounded bg-[var(--soft)] px-1 py-0.5 text-[13px]">set_wake_webhook</code> tool. You can also enter it here.
      </p>
      {webhook ? (
        <div className="mt-3 rounded-2xl bg-[var(--soft)] p-4 text-[14px]">
          <p className="font-semibold break-all">{webhook.url}</p>
          <p className="mt-0.5 text-[13px] text-muted-foreground">{webhook.hasSecret ? "Sent with an authorization key" : "Sent without an authorization key"}</p>
          <p role="status" className="mt-2 flex items-start gap-1.5 text-[13.5px]">
            {webhook.lastAttemptAt === null ? (
              <span className="text-muted-foreground">Not called yet</span>
            ) : webhook.lastOk ? (
              <><Check aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--live)]" /> Last call worked, {dateTime(webhook.lastAttemptAt)}</>
            ) : (
              <span className="flex items-start gap-1.5 text-[var(--danger)]">
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>Last call failed, {dateTime(webhook.lastAttemptAt)}{webhook.lastError ? `: ${webhook.lastError}` : ""}</span>
              </span>
            )}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2.5">
            <Button variant="outline" className="h-10 rounded-full bg-card px-4 font-bold" aria-expanded={editing} onClick={() => setEditing(!editing)}>
              Change
            </Button>
            <ConfirmAction label="Remove" prompt="Remove the wake address?" confirmLabel="Remove" done="Wake address removed" danger onConfirm={() => clear({})} />
          </div>
        </div>
      ) : null}
      {!webhook || editing ? (
        <form onSubmit={submit} className="mt-3 grid gap-3">
          <div className="grid gap-1.5">
            <label htmlFor="wake-url" className="text-[13px] font-semibold text-muted-foreground">Wake address (HTTPS)</label>
            <Input id="wake-url" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" autoComplete="off" spellCheck={false} className="h-11 rounded-xl bg-card text-[15px]" />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="wake-secret" className="text-[13px] font-semibold text-muted-foreground">Authorization key, if the address needs one</label>
            <Input id="wake-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" className="h-11 rounded-xl bg-card text-[15px]" />
            <span className="text-[13px] text-muted-foreground">Relay sends it as a Bearer token with each call.</span>
          </div>
          <Button type="submit" className="h-10 justify-self-start rounded-full px-4 font-bold" disabled={busy || !url.trim()}>
            {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null} Save wake address
          </Button>
        </form>
      ) : null}
    </>
  );
}


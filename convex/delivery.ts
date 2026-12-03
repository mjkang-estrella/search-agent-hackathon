// How news reaches a member's agent. Each piece of news is an update row. When a member has a webhook,
// Relay calls it once to wake the agent, and the agent then reads the updates through the connector.
// A member with no webhook gets the same updates the next time their agent calls any connector tool.
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { privateAddress, safeWebhookUrl } from "../lib/rules";
import type { vUpdateKind } from "./validators";

/** Updates that arrive within this window share one wake. */
const WAKE_DELAY_MS = 5_000;
/** Waits before the second and third attempt. After three failures Relay stops and the agent picks updates up on its next call. */
const RETRY_AFTER_MS = [60_000, 10 * 60_000];

type UpdateRef = { proposalId?: Id<"proposals">; conversationId?: Id<"conversations"> };

export async function notify(
  ctx: MutationCtx,
  userId: Id<"users">,
  update: UpdateRef & { kind: typeof vUpdateKind.type; summary: string },
): Promise<void> {
  await ctx.db.insert("updates", {
    userId, kind: update.kind, proposalId: update.proposalId ?? null, conversationId: update.conversationId ?? null,
    summary: update.summary, createdAt: Date.now(), seenAt: null,
  });
  const webhook = await ctx.db.query("agentWebhooks").withIndex("by_user", (q) => q.eq("userId", userId)).first();
  if (!webhook) return;
  if (await ctx.db.query("wakes").withIndex("by_user", (q) => q.eq("userId", userId)).first()) return;
  const wakeId = await ctx.db.insert("wakes", { userId, attempts: 0, createdAt: Date.now() });
  await ctx.scheduler.runAfter(WAKE_DELAY_MS, internal.delivery.wake, { wakeId });
}

async function unseen(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db.query("updates").withIndex("by_user_seen_at", (q) => q.eq("userId", userId).eq("seenAt", null)).take(100);
}

/** When the member's newest unseen update was written, or 0. Read on its own so a long backlog cannot hide it. */
async function newestUnseen(ctx: QueryCtx, userId: Id<"users">): Promise<number> {
  const u = await ctx.db.query("updates").withIndex("by_user_seen_at", (q) => q.eq("userId", userId).eq("seenAt", null)).order("desc").first();
  return u?.createdAt ?? 0;
}

/** Marks updates as picked up: all of a member's, or only those about one proposal or conversation. */
export async function markSeen(ctx: MutationCtx, userId: Id<"users">, only?: UpdateRef): Promise<void> {
  const now = Date.now();
  for (const u of await unseen(ctx, userId)) {
    if (only?.proposalId && u.proposalId !== only.proposalId) continue;
    if (only?.conversationId && (u.conversationId !== only.conversationId || u.kind !== "message")) continue;
    await ctx.db.patch(u._id, { seenAt: now });
  }
}

export async function unseenCount(ctx: QueryCtx, userId: Id<"users">): Promise<number> {
  return (await unseen(ctx, userId)).length;
}

export const wakeContext = internalQuery({
  args: { wakeId: v.id("wakes") },
  handler: async (ctx, { wakeId }) => {
    const wake = await ctx.db.get(wakeId);
    if (!wake) return null;
    const webhook = await ctx.db.query("agentWebhooks").withIndex("by_user", (q) => q.eq("userId", wake.userId)).first();
    const updates = await unseen(ctx, wake.userId);
    return {
      attempts: wake.attempts,
      webhook: webhook && { url: webhook.url, secret: webhook.secret },
      summaries: updates.map((u) => u.summary),
      // The newest update this wake tells the agent about. Anything later needs a wake of its own.
      through: await newestUnseen(ctx, wake.userId),
    };
  },
});

const RESOLVER = "https://cloudflare-dns.com/dns-query";

/**
 * Looks up where a webhook's name points and refuses private addresses, so a public-looking name cannot
 * aim Relay at an internal network. Returns the reason the webhook may not be called, or null.
 * The lookup and the call are separate requests, so a name that changes its answer between them is not caught here.
 */
async function resolvesToPublic(hostname: string): Promise<string | null> {
  if (/^[\d.]+$/.test(hostname) || hostname.startsWith("[")) return null; // a literal address, already checked by safeWebhookUrl
  const addresses: string[] = [];
  for (const type of ["A", "AAAA"]) {
    try {
      const res = await fetch(`${RESOLVER}?name=${encodeURIComponent(hostname)}&type=${type}`, { headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(5_000) });
      if (!res.ok) return "Relay could not look up the webhook address";
      // Reading the body can fail too. Any failure here must end as a reason, so the wake is retried and then closed.
      const body = (await res.json()) as { Answer?: { type: number; data: string }[] };
      // Type 1 is an IPv4 address and type 28 an IPv6 address. Other records, such as aliases, are steps on the way.
      for (const a of body.Answer ?? []) if (a.type === 1 || a.type === 28) addresses.push(String(a.data));
    } catch {
      return "Relay could not look up the webhook address";
    }
  }
  if (addresses.length === 0) return "The webhook address does not exist";
  return addresses.some(privateAddress) ? "The webhook must be a public address" : null;
}

/** Calls the member's webhook. The body is a short summary; the agent fetches the rest with get_updates. */
export const wake = internalAction({
  args: { wakeId: v.id("wakes") },
  handler: async (ctx, { wakeId }): Promise<void> => {
    const context = await ctx.runQuery(internal.delivery.wakeContext, { wakeId });
    if (!context) return;
    if (!context.webhook || context.summaries.length === 0) {
      await ctx.runMutation(internal.delivery.wakeResult, { wakeId, called: false, error: null, retryInMs: null, url: null, through: context.through });
      return;
    }
    let error: string | null = safeWebhookUrl(context.webhook.url);
    if (!error) error = await resolvesToPublic(new URL(context.webhook.url).hostname);
    if (!error) {
      try {
        const res = await fetch(context.webhook.url, {
          method: "POST",
          redirect: "manual", // a redirect could point the key at another host
          headers: { "Content-Type": "application/json", ...(context.webhook.secret ? { Authorization: `Bearer ${context.webhook.secret}` } : {}) },
          body: JSON.stringify({
            source: "relay",
            event: "updates",
            count: context.summaries.length,
            summaries: context.summaries.slice(0, 10),
            instruction: "Call the Relay get_updates tool, then tell the user what is new.",
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) error = `The webhook answered ${res.status}`;
      } catch (e) {
        error = (e as Error).name === "TimeoutError" ? "The webhook did not answer within 10 seconds" : `The webhook could not be reached: ${(e as Error).message}`;
      }
    }
    const retryInMs = error ? (RETRY_AFTER_MS[context.attempts] ?? null) : null;
    await ctx.runMutation(internal.delivery.wakeResult, { wakeId, called: true, error, retryInMs, url: context.webhook.url, through: context.through });
  },
});

export const wakeResult = internalMutation({
  args: {
    wakeId: v.id("wakes"), called: v.boolean(), error: v.union(v.string(), v.null()), retryInMs: v.union(v.number(), v.null()),
    url: v.union(v.string(), v.null()), // the webhook that was called
    through: v.number(), // the newest update the call covered
  },
  handler: async (ctx, { wakeId, called, error, retryInMs, url, through }) => {
    const wake = await ctx.db.get(wakeId);
    if (!wake) return;
    const webhook = await ctx.db.query("agentWebhooks").withIndex("by_user", (q) => q.eq("userId", wake.userId)).first();
    // The result belongs to the webhook that was called. The member may have replaced it during the call.
    if (webhook && called && webhook.url === url) await ctx.db.patch(webhook._id, { lastAttemptAt: Date.now(), lastOk: error === null, lastError: error });
    if (error && retryInMs !== null) {
      await ctx.db.patch(wakeId, { attempts: wake.attempts + 1 });
      await ctx.scheduler.runAfter(retryInMs, internal.delivery.wake, { wakeId });
      return;
    }
    // An update that arrived during the call found this wake still open and did not start its own. Wake again for it.
    const later = webhook && !error && (await newestUnseen(ctx, wake.userId)) > through;
    if (later) {
      await ctx.db.patch(wakeId, { attempts: 0 });
      await ctx.scheduler.runAfter(WAKE_DELAY_MS, internal.delivery.wake, { wakeId });
    } else {
      await ctx.db.delete(wakeId);
    }
  },
});

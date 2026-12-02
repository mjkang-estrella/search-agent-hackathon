// How news reaches a member's agent. Each piece of news is an update row. When a member has a webhook,
// Relay calls it once to wake the agent, and the agent then reads the updates through the connector.
// A member with no webhook gets the same updates the next time their agent calls any connector tool.
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { safeWebhookUrl } from "../lib/rules";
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
    return { attempts: wake.attempts, webhook: webhook && { url: webhook.url, secret: webhook.secret }, summaries: updates.map((u) => u.summary) };
  },
});

/** Calls the member's webhook. The body is a short summary; the agent fetches the rest with get_updates. */
export const wake = internalAction({
  args: { wakeId: v.id("wakes") },
  handler: async (ctx, { wakeId }): Promise<void> => {
    const context = await ctx.runQuery(internal.delivery.wakeContext, { wakeId });
    if (!context) return;
    if (!context.webhook || context.summaries.length === 0) {
      await ctx.runMutation(internal.delivery.wakeResult, { wakeId, called: false, error: null, retryInMs: null });
      return;
    }
    let error: string | null = safeWebhookUrl(context.webhook.url);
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
    await ctx.runMutation(internal.delivery.wakeResult, { wakeId, called: true, error, retryInMs });
  },
});

export const wakeResult = internalMutation({
  args: { wakeId: v.id("wakes"), called: v.boolean(), error: v.union(v.string(), v.null()), retryInMs: v.union(v.number(), v.null()) },
  handler: async (ctx, { wakeId, called, error, retryInMs }) => {
    const wake = await ctx.db.get(wakeId);
    if (!wake) return;
    const webhook = await ctx.db.query("agentWebhooks").withIndex("by_user", (q) => q.eq("userId", wake.userId)).first();
    if (webhook && called) await ctx.db.patch(webhook._id, { lastAttemptAt: Date.now(), lastOk: error === null, lastError: error });
    if (error && retryInMs !== null) {
      await ctx.db.patch(wakeId, { attempts: wake.attempts + 1 });
      await ctx.scheduler.runAfter(retryInMs, internal.delivery.wake, { wakeId });
    } else {
      await ctx.db.delete(wakeId);
    }
  },
});

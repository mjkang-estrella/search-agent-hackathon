// How a member's agent reaches Relay: one key per member for the connector, and an optional webhook that wakes the agent.
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { safeWebhookUrl } from "../lib/rules";
import { isMember, requireMember, requireMemberId } from "./members";
import { newToken, sha256Hex } from "./secrets";

function connectorUrl(): string {
  return `${process.env.CONVEX_SITE_URL ?? ""}/mcp`;
}

/** What the connect page shows. The key itself is never returned here. */
export const getConnection = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireMember(ctx);
    const key = await ctx.db.query("agentKeys").withIndex("by_user", (q) => q.eq("userId", user._id)).first();
    const webhook = await ctx.db.query("agentWebhooks").withIndex("by_user", (q) => q.eq("userId", user._id)).first();
    return {
      connectorUrl: connectorUrl(),
      skillUrl: `${process.env.APP_URL ?? ""}/relay-skill/SKILL.md`,
      key: key && { hint: key.hint, createdAt: key.createdAt, lastUsedAt: key.lastUsedAt, lastAgent: key.lastAgent },
      webhook: webhook && { url: webhook.url, hasSecret: webhook.secret !== null, lastAttemptAt: webhook.lastAttemptAt, lastOk: webhook.lastOk, lastError: webhook.lastError },
    };
  },
});

/** Issues the member's agent key and returns it once. An earlier key stops working. */
export const issueKey = mutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const user = await requireMember(ctx);
    for (const old of await ctx.db.query("agentKeys").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()) await ctx.db.delete(old._id);
    const key = newToken("relay_");
    await ctx.db.insert("agentKeys", { userId: user._id, keyHash: await sha256Hex(key), hint: key.slice(-4), createdAt: Date.now(), lastUsedAt: null, lastAgent: null });
    return key;
  },
});

export const revokeKey = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireMember(ctx);
    for (const old of await ctx.db.query("agentKeys").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()) await ctx.db.delete(old._id);
  },
});

/** The member a key belongs to, or null. Called by the connector on every request. */
export const memberForKey = internalMutation({
  args: { key: v.string(), agent: v.union(v.string(), v.null()) },
  handler: async (ctx, { key, agent }): Promise<Id<"users"> | null> => {
    if (!key.startsWith("relay_")) return null;
    const keyHash = await sha256Hex(key);
    const row = await ctx.db.query("agentKeys").withIndex("by_hash", (q) => q.eq("keyHash", keyHash)).first();
    if (!row || !isMember(await ctx.db.get(row.userId))) return null;
    const now = Date.now();
    // Once a minute is enough for the "last used" line, and keeps reads from conflicting with a write per call.
    if (!row.lastUsedAt || now - row.lastUsedAt > 60_000 || (agent && agent !== row.lastAgent)) {
      await ctx.db.patch(row._id, { lastUsedAt: now, lastAgent: agent ?? row.lastAgent });
    }
    return row.userId;
  },
});

export async function saveWebhook(
  ctx: { db: import("./_generated/server").MutationCtx["db"] },
  userId: Id<"users">,
  url: string,
  secret: string | null,
): Promise<void> {
  const problem = safeWebhookUrl(url);
  if (problem) throw new ConvexError(problem);
  for (const old of await ctx.db.query("agentWebhooks").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(old._id);
  await ctx.db.insert("agentWebhooks", {
    userId, url: url.trim(), secret: secret?.trim() || null, createdAt: Date.now(), lastAttemptAt: null, lastOk: null, lastError: null,
  });
}

/** Sets the URL Relay calls to wake the member's agent, with the key that agent platform issued for it. */
export const setWebhook = mutation({
  args: { url: v.string(), secret: v.union(v.string(), v.null()) },
  handler: async (ctx, { url, secret }) => {
    const user = await requireMember(ctx);
    await saveWebhook(ctx, user._id, url, secret);
  },
});

export const clearWebhook = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireMember(ctx);
    for (const old of await ctx.db.query("agentWebhooks").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()) await ctx.db.delete(old._id);
  },
});

export const setWebhookForAgent = internalMutation({
  args: { userId: v.id("users"), url: v.string(), secret: v.union(v.string(), v.null()) },
  handler: async (ctx, { userId, url, secret }) => {
    // The connector checked the key when the request arrived. The account may have been deleted since.
    await requireMemberId(ctx, userId);
    await saveWebhook(ctx, userId, url, secret);
  },
});
